import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { NtExecutable, NtExecutableResource } from 'pe-library';

// electron-winstaller 5.4.4, selected by package-lock.json. Updating that
// build tool requires reviewing its bootstrap code and this explicit pin.
export const SQUIRREL_STUB_SHA256 = 'd823e6d954f7e445fbbb5c04e40a39cf248a3621f9eccbafdf3f0f1e7acb11dd';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const align = (n, size) => Math.ceil(n / size) * size;
const fail = message => { throw Error('PACKAGE_INPUT: Squirrel stub ' + message); };

// pe-library exposes resource values, but intentionally omits directory
// metadata, unreachable entries and alignment padding. Account for every raw
// resource byte as well, so a semantically equivalent resource table cannot
// smuggle unrelated content. The selected Squirrel writer emits three levels
// (type/name/language), resource directory version 4.0 and zero reserved
// fields. Windows fills data-alignment bytes with PAD and the final file
// alignment with PADDINGXXPADDING; those exact bounded patterns are validated.
function validateResourceStorage(section, fileAlignment) {
  const bytes = Buffer.from(section.data), used = new Uint8Array(bytes.length);
  const limit = section.info.virtualSize, identities = new Set(), payloads = [];
  const claim = (offset, size, boundary = limit) => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > boundary)
      fail('resource storage out of bounds');
    for (let i = offset; i < offset + size; i++) {
      if (used[i]) fail('overlapping resource storage');
      used[i] = 1;
    }
  };
  const readName = value => {
    if (!(value & 0x80000000)) return value;
    const offset = value & 0x7fffffff;
    claim(offset,2);
    const length = bytes.readUInt16LE(offset);
    if (!length || length > 4096) fail('resource name length invalid');
    claim(offset + 2,length * 2);
    const name = bytes.subarray(offset + 2,offset + 2 + length * 2).toString('utf16le');
    if (name.includes('\0')) fail('resource name contains NUL');
    return name;
  };
  const visit = (offset, depth, prefix) => {
    claim(offset,16);
    if (bytes.readUInt32LE(offset) || bytes.readUInt32LE(offset + 4) || bytes.readUInt32LE(offset + 8) !== 4)
      fail('resource directory reserved metadata differs');
    const named = bytes.readUInt16LE(offset + 12), count = named + bytes.readUInt16LE(offset + 14);
    if (!count || count > 4096) fail('resource directory count invalid');
    claim(offset + 16,count * 8);
    const keys = new Set(); let previous;
    for (let i = 0; i < count; i++) {
      const entry = offset + 16 + i * 8, rawKey = bytes.readUInt32LE(entry), target = bytes.readUInt32LE(entry + 4);
      if (Boolean(rawKey & 0x80000000) !== (i < named)) fail('resource named/id ordering invalid');
      const key = readName(rawKey), identity = JSON.stringify(key);
      if (keys.has(identity)) fail('duplicate resource identity');
      if (typeof key === typeof previous && key <= previous) fail('resource identifiers are not ordered');
      keys.add(identity);
      previous = key;
      if (depth < 2) {
        if (!(target & 0x80000000)) fail('resource directory expected');
        visit(target & 0x7fffffff,depth + 1,[...prefix,key]);
      } else {
        if (target & 0x80000000) fail('resource data expected');
        claim(target,16);
        if (bytes.readUInt32LE(target + 12)) fail('resource data reserved field differs');
        const dataOffset = bytes.readUInt32LE(target) - section.info.virtualAddress;
        const size = bytes.readUInt32LE(target + 4);
        if (dataOffset % 4) fail('resource data alignment invalid');
        claim(dataOffset,size);
        payloads.push({ offset: dataOffset, size });
        const full = JSON.stringify([...prefix,key]);
        if (identities.has(full)) fail('duplicate resource identity');
        identities.add(full);
      }
    }
  };
  visit(0,0,[]);
  const padding = (offset, size, pattern) => {
    claim(offset,size,bytes.length);
    for (let i = 0; i < size; i++) if (bytes[offset + i] !== pattern[i % pattern.length])
      fail('resource padding pattern differs');
  };
  for (const payload of payloads) {
    const end = payload.offset + payload.size;
    padding(end,align(end,4) - end,Buffer.from('PAD'));
  }
  const dataEnd = Math.max(...payloads.map(payload => payload.offset + payload.size));
  // A larger raw section would conceal data rather than satisfy alignment.
  if (align(dataEnd,fileAlignment) !== bytes.length) fail('resource trailing extent invalid');
  const tail = align(dataEnd,4);
  padding(tail,bytes.length - tail,Buffer.from('PADDINGXXPADDING'));
  for (let i = 0; i < bytes.length; i++) if (!used[i] && bytes[i]) fail('unowned resource or alignment bytes at ' + i);
}

// Squirrel copies every resource from the branded application into its fixed
// bootstrap template. Only resource storage and relocation *placement* change;
// code, imports, data, relocation bytes and executable header authority do not.
export function validateSquirrelStub(bytes, templateBytes, applicationBytes) {
  try {
    if (digest(templateBytes) !== SQUIRREL_STUB_SHA256) fail('template pin mismatch');
    if (!Buffer.isBuffer(bytes) || bytes.length > 2 * 1024 * 1024) fail('size invalid');
    const template = NtExecutable.from(templateBytes), stub = NtExecutable.from(bytes);
    const application = NtExecutable.from(applicationBytes);
    if (stub.getExtraData()?.byteLength) fail('overlay refused');
    const expectedSections = template.getAllSections(), actualSections = stub.getAllSections();
    assert.equal(actualSections.length, expectedSections.length);
    const resource = actualSections.find(section => section.info.name === '.rsrc');
    assert(resource?.data);
    assert(resource.info.virtualSize > 0 && resource.info.virtualSize <= resource.data.byteLength);
    assert.equal(resource.info.sizeOfRawData, align(resource.info.virtualSize, template.getFileAlignment()));
    for (let i = 0; i < expectedSections.length; i++) {
      const expected = expectedSections[i], actual = actualSections[i];
      const info = { ...expected.info };
      if (info.name === '.rsrc') {
        info.virtualSize = resource.info.virtualSize;
        info.sizeOfRawData = resource.info.sizeOfRawData;
      } else if (info.name === '.reloc') {
        info.virtualAddress = align(resource.info.virtualAddress + resource.info.virtualSize, template.getSectionAlignment());
        info.pointerToRawData = resource.info.pointerToRawData + resource.info.sizeOfRawData;
      }
      assert.deepEqual(actual.info, info);
      if (info.name !== '.rsrc') assert.deepEqual(Buffer.from(actual.data ?? []), Buffer.from(expected.data ?? []));
    }
    const expectedHeader = Buffer.from(template.getRawHeader());
    const pe = expectedHeader.readUInt32LE(0x3c), optional = pe + 24;
    assert.equal(expectedHeader.readUInt16LE(optional), 0x10b);
    const relocation = actualSections.find(section => section.info.name === '.reloc');
    const initialized = actualSections.filter(section => section.info.characteristics & 0x40)
      .reduce((sum, section) => sum + section.info.sizeOfRawData, 0);
    expectedHeader.writeUInt32LE(initialized, optional + 8);
    expectedHeader.writeUInt32LE(align(relocation.info.virtualAddress + relocation.info.virtualSize, template.getSectionAlignment()), optional + 56);
    expectedHeader.writeUInt32LE(resource.info.virtualSize, optional + 96 + 2 * 8 + 4);
    expectedHeader.writeUInt32LE(relocation.info.virtualAddress, optional + 96 + 5 * 8);
    assert.deepEqual(Buffer.from(stub.getRawHeader()), expectedHeader);
    // Compare the raw section table and header alignment bytes too; parsed
    // section names/fields alone do not bind unused bytes in these regions.
    const sectionTable = expectedHeader.length, sectionCount = expectedSections.length;
    const expectedTable = Buffer.from(templateBytes.subarray(sectionTable,sectionTable + sectionCount * 40));
    for (let i = 0; i < sectionCount; i++) {
      const info = actualSections[i].info, offset = i * 40;
      if (info.name === '.rsrc') {
        expectedTable.writeUInt32LE(info.virtualSize,offset + 8);
        expectedTable.writeUInt32LE(info.sizeOfRawData,offset + 16);
      } else if (info.name === '.reloc') {
        expectedTable.writeUInt32LE(info.virtualAddress,offset + 12);
        expectedTable.writeUInt32LE(info.pointerToRawData,offset + 20);
      }
    }
    assert.deepEqual(bytes.subarray(sectionTable,sectionTable + sectionCount * 40),expectedTable);
    const paddingStart = sectionTable + sectionCount * 40, paddingEnd = expectedSections[0].info.pointerToRawData;
    assert.deepEqual(bytes.subarray(paddingStart,paddingEnd),templateBytes.subarray(paddingStart,paddingEnd));
    validateResourceStorage(resource,template.getFileAlignment());
    const resourceRows = exe => NtExecutableResource.from(exe).entries.map(entry => ({
      type: entry.type, id: entry.id, lang: entry.lang,
      codepage: entry.codepage, size: entry.bin.byteLength, sha256: digest(Buffer.from(entry.bin)),
    })).sort((a,b) => JSON.stringify([a.type,a.id,a.lang]).localeCompare(JSON.stringify([b.type,b.id,b.lang])));
    const expectedResources = resourceRows(application).map(entry => ({ ...entry, codepage: 1252 }));
    assert.deepEqual(resourceRows(stub), expectedResources);
    return { status: 'SQUIRREL_STUB_IDENTITY_PASS', templateSha256: SQUIRREL_STUB_SHA256, sha256: digest(bytes) };
  } catch (error) {
    if (error.message?.startsWith('PACKAGE_INPUT:')) throw error;
    fail('executable code, header or application resources differ');
  }
}
