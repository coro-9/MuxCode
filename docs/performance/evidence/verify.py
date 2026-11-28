"""Check the sealed inputs, every recorded grade and the published arithmetic without running model code."""
import csv
import hashlib
import json
import math
import statistics
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent

def digest(data):
    return hashlib.sha256(data).hexdigest()

def read(name):
    return json.loads((ROOT / name).read_bytes())

def check(condition, message):
    if not condition:
        raise ValueError(message)

def reduced(baseline, treatment):
    return 100 * (baseline - treatment) / baseline

def check_bundle():
    for line in (ROOT / 'SHA256SUMS.txt').read_text(encoding='utf-8').splitlines():
        expected, name = line.split('  ', 1)
        check(Path(name).name == name and digest((ROOT / name).read_bytes()) == expected, 'File integrity: ' + name)

def check_recorded_grades(rows, tasks):
    with ZipFile(ROOT / 'functional-replay-source.zip') as archive:
        files = json.loads(archive.read('SHA256SUMS.json'))['files']
        reference = read('source-provenance.json')['qualifiedArchive']
        omitted = reference['omittedFile']
        check(omitted in files, 'Original runtime pin missing')
        expected_names = {entry['path'] for entry in files} - {omitted['path']}
        guide = reference['packagingGuide']
        check(digest(archive.read(guide)) == reference['packagingGuideSha256'], 'Source-only setup guide')
        check(set(archive.namelist()) == expected_names | {'SHA256SUMS.json', guide}, 'Replay file set')
        for entry in files:
            if entry != omitted:
                content = archive.read(entry['path'])
                check((len(content), digest(content)) == (entry['bytes'], entry['sha256']), entry['path'])
        for task in tasks:
            prefix = 'fixtures/' + task['task'] + '/'
            prompt = archive.read(prefix + 'prompt.txt')
            # The common prompt includes the names of visible files but omits their contents.
            provider_prompt = prompt.decode('utf-8').strip() + '\n\nProject files\n' + '\n'.join(f['name'] for f in task['files'])
            check(digest(provider_prompt.encode('utf-8')) == task['promptSha256'], 'Prompt identity')
            for item in task['files']:
                content = archive.read(prefix + 'project/' + item['name'])
                check((len(content), digest(content)) == (item['bytes'], item['sha256']), 'Task file ' + item['name'])
        items = {item['slot']: item for item in json.loads(archive.read('REPLAY_ITEMS.json'))['items']}
        outcomes = {}
        for row in rows:
            slot = row['slot']
            item = items[slot]
            grade = json.loads(archive.read('expected/' + slot + '.json'))
            check(item['trialSha256'] == row['originalTrialSha256'], 'Original trial ' + slot)
            check(item['originalGradeSha256'] == row['originalGradeSha256'] == grade['originalGradeSha256'], 'Original grade ' + slot)
            check(item['candidateSha256'] == row['candidateSha256'] == grade['candidateSha256'] ==
                  digest(archive.read('answers/' + slot + '.mjs')), 'Candidate ' + slot)
            cases = grade['caseResults']
            check(len(cases) == grade['cases'] and len({case['index'] for case in cases}) == len(cases), 'Case count ' + slot)
            passed = sum(case['passed'] and case['actualSha256'] == case['expectedSha256'] for case in cases)
            check(passed == grade['passed'] == item['passed'] and item['status'] == grade['status'], 'Case results ' + slot)
            outcomes[slot] = grade
        return outcomes

def check_current():
    source = read('run-receipts.json')
    rows = source['rows']
    with (ROOT / 'current-trials.csv').open(encoding='utf-8', newline='') as handle:
        table = {row['run']: row for row in csv.DictReader(handle)}
    check(len(rows) == len(table) == 12 and len({r['slot'] for r in rows}) == 12, 'Trial count')
    tasks = {t['task']: t for t in source['tasks']}
    grades = check_recorded_grades(rows, source['tasks'])
    estimates = {}
    for row in rows:
        slot = row['slot']
        csv_row = table[slot]
        tokens = row['tokens']
        calls = row['toolCalls']
        route, http = row['routing'], row['jevTransport']
        task = tasks[row['task']]
        check(row['model'] == 'gpt-6.1-sol' and row['effortRequested'] == 'medium', 'Model and effort')
        check((row['promptSha256'], row['inventorySha256']) == (task['promptSha256'], task['inventorySha256']), 'Matched inputs')
        check(row['turnStarts'] == 1 and tokens['totalTokens'] == tokens['inputTokens'] + tokens['outputTokens'], 'Token validity ' + slot)
        check(source['observedOrder'][row['orderObserved'] - 1] == slot, 'Order ' + slot)
        if http:
            check(http['remoteResponseParsed'] and http['httpStatus'] == 200 and http['postCount'] == 1 and
                  http['bundle'] == route['decisionBundle'] == 'EDIT' and not route['fallbackUsed'] and
                  route['promptSha256'] == row['promptSha256'] and http['model'] == 'jev-1.14.0', 'Routing ' + slot)
        check(bool(http and route) == (row['arm'] == 'adaptive'), 'Arm routing ' + slot)
        grade = grades[slot]
        expected = dict(block=row['block'], repetition=row['repetition'], task=row['task'], arm=row['arm'],
                        input=tokens['inputTokens'], cached=tokens['cachedInputTokens'],
                        uncached=tokens['inputTokens'] - tokens['cachedInputTokens'], output=tokens['outputTokens'],
                        total=tokens['totalTokens'], reasoning=tokens['reasoningOutputTokens'], turns=row['turnStarts'],
                        passed=grade['passed'], cases=grade['cases'], gradeStatus=grade['status'], status=row['status'],
                        usageEvents=row['usageEvents'], schemaBytes=row['allToolSchemaBytes'],
                        ecoToolsExposed=len(row['ecoSchemas']), toolResultBytes=sum(call['returnedUtf8Bytes'] for call in calls),
                        ecoReads=sum(call['success'] and call['name']=='eco_read_file' for call in calls),
                        workspaceReads=sum(call['success'] and call['name']=='workspace_read_file' for call in calls),
                        denials=sum(not call['success'] for call in calls), jevPOSTs=http['postCount'] if http else 0,
                        jevParsed=bool(http and http['remoteResponseParsed']), jevHttp=http['httpStatus'] if http else None,
                        jevInput=http['inputTokens'] if http else None, jevOutput=http['outputTokens'] if http else None,
                        jevBundle=route['decisionBundle'] if route else None, jevConfidence=route['decisionConfidence'] if route else None,
                        jevLatencyMs=http['wallMs'] if http else None, jevFallback=route['fallbackUsed'] if route else None,
                        jevFallbackReason=http['fallbackReason'] if http else None, wallSeconds=row['elapsedMs']/1000,
                        turnSeconds=row['turnMs']/1000, configSeconds=row['configurationMs']/1000,
                        driverCpuSeconds=row['driverCpuMs']/1000, attributableQuota=row['quotaAttributed'],
                        billableSolHttpCount=row['billableSolRequests'])
        for key, value in expected.items():
            check(csv_row[key] == ('' if value is None else str(value)), slot + ' field ' + key)
    for arm in ('sol','eco','adaptive'):
        group = [r for r in rows if r['arm'] == arm]
        check(len(group) == 4 and len({(r['task'], r['repetition']) for r in group}) == 4, 'Pairing ' + arm)
        inputs = sum(r['tokens']['inputTokens'] for r in group)
        estimates[arm] = dict(input=inputs, uncached=inputs-sum(r['tokens']['cachedInputTokens'] for r in group),
                              output=sum(r['tokens']['outputTokens'] for r in group),
                              solved=sum(grades[r['slot']]['status'] == 'PASS' for r in group),
                              caseExecutions=sum(grades[r['slot']]['cases'] for r in group),
                              wallMedianSeconds=statistics.median(r['elapsedMs']/1000 for r in group))
    totals = [estimates[a]['input'] for a in ('sol', 'eco', 'adaptive')]
    check(totals == [147227,160988,148829], 'Unexpected three-arm totals')
    blocks = []
    for block in range(1,5):
        subset = {r['arm']: r['tokens']['inputTokens'] for r in rows if r['block']==block}
        check(len(subset)==3, 'Incomplete block')
        blocks.append(subset)
    router = [r['jevTransport'] for r in rows if r['jevTransport']]
    return {'arms':estimates,'adaptiveVsEcoInputReductionPercent':reduced(totals[1],totals[2]),
            'adaptiveVsSolInputIncreasePercent':-reduced(totals[0],totals[2]),
            'blocksWithLowerAdaptiveInputThanEco':sum(b['adaptive']<b['eco'] for b in blocks),
            'matchedBlocks':blocks,'jevSeparate':{'calls':len(router),'input':sum(h['inputTokens'] for h in router),
             'output':sum(h['outputTokens'] for h in router),'medianRequestWallMs':statistics.median(h['wallMs'] for h in router)}}

def check_other_studies():
    for test in read('history-summary.json')['experiments'].values():
        for key, cells in test['metrics'].items():
            check(cells['off']-cells['on'] == cells['absoluteReduction'] and
                  math.isclose(reduced(cells['off'],cells['on']),cells['reductionPercent'],abs_tol=1e-7), key)
            for arm in ('off','on'):
                raw = test['armSourceCounts'][arm]
                if key in raw['primary']:
                    check(cells[arm] == raw['primary'][key], 'Historic totals')
                if key == 'capturedCompletedToolTextBytes':
                    check(cells[arm] == sum(turn['toolTextBytes']['total'] for turn in raw['turns']), 'Historic tool text')
    p = read('public-subset.json')
    check(digest((ROOT/'public-subset-replay.zip').read_bytes())==p['replayArchiveSha256'], 'Public subset replay')
    for arm, summary in p['summary'].items():
        model, setting = arm.split()
        group = [r for r in p['perAttempt'] if r['model'].endswith(model.lower()) and r['eco']==setting and r['turnStarts']]
        result = {'modelTurns':sum(r['turnStarts'] for r in group),'solutionsPassing':sum(r['status']=='PASS' for r in group),
                  'totalTokens':sum(r['totalTokens'] for r in group),'totalInput':sum(r['inputTokens'] for r in group),
                  'totalOutput':sum(r['outputTokens'] for r in group),'testAssertionsPassed':sum(r['testsPassed'] for r in group),
                  'testItemsRun':sum(r['testsRun'] for r in group)}
        for key, value in result.items():
            check(value == summary[key], 'Public subset ' + arm + ' ' + key)

if __name__ == '__main__':
    check_bundle()
    current = check_current()
    check_other_studies()
    print(json.dumps(current, indent=2))
    print('PASS. Evidence hashes, original candidate and grade bindings, row arithmetic and historical/public counts verified.')
