// The release verifier is a pinned bundle of the existing application policy
// code. SYSTEM owns all inputs except the bounded signed release/request. This
// class cannot initialize trust. It creates an installer only under the exact
// standard token retained from the authenticated parent, with no user fallback.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace MuxCode.UpdateTrust {
 public sealed class ReleaseAuthorityConfiguration {
  public int Schema=1,Session;
  public string Sid,InstallationId,Binding,InstallRoot,StagingRoot,MainPath,MainSha256,AsarPath,AsarSha256;
  public string BridgePath,BridgeSha256,NodePath,NodeSha256,ValidatorPath,ValidatorSha256,InstallationJson;
 }
 public sealed class ReleaseAuthority:IDisposable {
  public const string Root=AuthorityDeployment.Root;
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
  readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=20};
  readonly List<MuxCodeUpdateHandles.FileLease> pins=new List<MuxCodeUpdateHandles.FileLease>();
  readonly ReleaseAuthorityConfiguration c;
  readonly ProtectedState state;
  readonly ProtectedLedger ledger;
  readonly OperationJournal operations;
  readonly Dictionary<string,object> installation;
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  static bool Hex(string v){return v!=null&&System.Text.RegularExpressions.Regex.IsMatch(v,"^[a-f0-9]{64}$");}
  static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
  static Dictionary<string,object> Obj(object value){var d=value as Dictionary<string,object>;Need(d!=null,"AUTHORITY_OBJECT");return d;}
  static string Str(Dictionary<string,object> d,string k){object v;Need(d.TryGetValue(k,out v)&&v is string,"AUTHORITY_STRING");return (string)v;}
  static long Number(Dictionary<string,object> d,string k){object v;Need(d.TryGetValue(k,out v)&&(v is int||v is long)&&Convert.ToInt64(v)>=0&&Convert.ToInt64(v)<=9007199254740991L,"AUTHORITY_COUNTER");return Convert.ToInt64(v);}
  static void ProtectedRead(string path){
   var acl=File.GetAccessControl(path);string owner=acl.GetOwner(typeof(SecurityIdentifier)).Value;
   Need(owner=="S-1-5-18"||owner=="S-1-5-32-544","AUTHORITY_CONFIG_OWNER");
   // Read/query is harmless. No untrusted principal may write, delete, change
   // ownership, or replace a protected executable/configuration through its ACL.
   const FileSystemRights mutate=FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership|FileSystemRights.DeleteSubdirectoriesAndFiles;
   foreach(FileSystemAccessRule r in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))
    if(r.AccessControlType==AccessControlType.Allow&&r.IdentityReference.Value!="S-1-5-18"&&r.IdentityReference.Value!="S-1-5-32-544")Need((r.FileSystemRights&mutate)==0,"AUTHORITY_CONFIG_WRITABLE");
  }
  MuxCodeUpdateHandles.FileLease Pin(string path,string digest,long cap){
   Need(Hex(digest),"AUTHORITY_PIN");var f=new MuxCodeUpdateHandles.FileLease(path,cap);
   try{ProtectedRead(path);Need(f.Hash(false)==digest,"AUTHORITY_PIN_MISMATCH");pins.Add(f);return f;}catch{f.Dispose();throw;}
  }
  public ReleaseAuthority(){
   Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18"&&Environment.Is64BitProcess,"AUTHORITY_REQUIRES_X64_SYSTEM");
   try{
    string config=Path.Combine(Root,"installation.json");
    var held=new MuxCodeUpdateHandles.FileLease(config,32768);pins.Add(held);ProtectedRead(config);
    string raw=File.ReadAllText(config,Utf8);Need(Hash(Utf8.GetBytes(raw))==held.Hash(false),"AUTHORITY_CONFIG_CHANGED");
    c=json.Deserialize<ReleaseAuthorityConfiguration>(raw);Need(c!=null&&json.Serialize(c)==raw&&c.Schema==1&&AuthorityDeployment.ValidEnrollmentSession(c.Session),"AUTHORITY_CONFIG");
    Need(System.Text.RegularExpressions.Regex.IsMatch(c.Sid??"",@"^S-1-5-21-\d+-\d+-\d+-\d+$")&&System.Text.RegularExpressions.Regex.IsMatch(c.InstallationId??"","^[A-Za-z0-9_-]{1,128}$")&&Hex(c.Binding),"AUTHORITY_INSTALLATION");
    foreach(string p in new[]{c.InstallRoot,c.StagingRoot,c.MainPath,c.AsarPath,c.BridgePath,c.NodePath,c.ValidatorPath})MuxCodeUpdateHandles.Canonical(p);
    Need(c.StagingRoot==Path.Combine(c.InstallRoot,"update-staging")&&c.BridgePath==Path.Combine(Root,@"bin\UpdateAuthorityHost.exe")&&c.NodePath==Path.Combine(Root,@"bin\node.exe")&&c.ValidatorPath==Path.Combine(Root,@"bin\update-authority-validator.cjs"),"AUTHORITY_FIXED_PATHS");
    installation=Obj(json.DeserializeObject(c.InstallationJson));
    Need(Str(installation,"installationId")==c.InstallationId&&Str(installation,"binding")==c.Binding&&Str(installation,"installedMainSha256")==c.MainSha256,"AUTHORITY_INSTALLER_BINDING");
    string version=Str(installation,"installedVersion");Need(System.Text.RegularExpressions.Regex.IsMatch(version,@"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$"),"AUTHORITY_INSTALLED_VERSION");
    Need(c.MainPath==Path.Combine(c.InstallRoot,"app-"+version,"muxcode.exe")&&c.AsarPath==Path.Combine(c.InstallRoot,"app-"+version,@"resources\app.asar"),"AUTHORITY_INSTALLED_LAYOUT");
    // Only the explicit manifest mode is currently implemented by this native
    // dispatch boundary. Authenticode must acquire its own WinVerifyTrust path;
    // it is never silently treated as manifest mode.
    Need(Str(installation,"publisherSignature")=="ed25519-manifest"&&Str(installation,"updaterCertificateSha256")==new string('0',64),"AUTHORITY_UNSUPPORTED_PUBLISHER_MODE");
    Pin(c.BridgePath,c.BridgeSha256,512L*1024*1024);Pin(c.NodePath,c.NodeSha256,512L*1024*1024);Pin(c.ValidatorPath,c.ValidatorSha256,4*1024*1024);
    var scratchAcl=Directory.GetAccessControl(Path.Combine(Root,"scratch"));string scratchOwner=scratchAcl.GetOwner(typeof(SecurityIdentifier)).Value;
    Need(scratchOwner=="S-1-5-18"||scratchOwner=="S-1-5-32-544","AUTHORITY_SCRATCH_OWNER");
    foreach(FileSystemAccessRule rule in scratchAcl.GetAccessRules(true,true,typeof(SecurityIdentifier)))if(rule.AccessControlType==AccessControlType.Allow)Need(rule.IdentityReference.Value=="S-1-5-18"||rule.IdentityReference.Value=="S-1-5-32-544","AUTHORITY_SCRATCH_NOT_PRIVATE");
    state=ProtectedState.Open(Path.Combine(Root,"state"),c.InstallationId,c.Binding);
    ledger=ProtectedLedger.Open(state,Path.Combine(Root,"state"),c.Binding,version);
    operations=new OperationJournal(Path.Combine(Root,"state"));
    var prior=operations.Read();
    Need(prior!=null||state.Read().Consumed.Length==0,"AUTHORITY_OPERATION_JOURNAL_MISSING");
    if(prior!=null&&prior.Stage=="prepared"){
     // Start is strictly after a durable consumed-stage mark. This stage proves
     // no installer was created, so a later fresh authorization may retry with
     // a new authority-owned attempt, preserving any already-burned claim.
     operations.Mark("aborted-before-start",0,null,0);prior=operations.Read();
    }
    if(prior!=null&&prior.Stage=="running"){
     // Only a newly retained, fully identified live process can restore real
     // exit observation. An already-gone installer remains ambiguous forever;
     // installed bytes or RELEASES are not a substitute for its exit result.
#if MUXCODE_AUTHORITY_PRODUCTION
     int recoveredExit=StandardUserProcess.ObserveExistingExit(prior.InstallerPid,prior.InstallerCreationTicks,c.Sid,prior.InstallerSession,Path.Combine(c.InstallRoot,"Update.exe"),Str(installation,"updaterSha256"),120000,prior.InstallerLogonSid);
#else
     int recoveredExit=StandardUserProcess.ObserveExistingExit(prior.InstallerPid,prior.InstallerCreationTicks,c.Sid,c.Session,Path.Combine(c.InstallRoot,"Update.exe"),Str(installation,"updaterSha256"),120000);
#endif
     operations.Mark("installer-exited",prior.InstallerPid,prior.InstallerCreationTicks,recoveredExit);prior=operations.Read();
    }
    if(prior!=null&&prior.Stage=="installer-exited"&&prior.InstallerExit!=0){
     operations.Mark("failed",prior.InstallerPid,prior.InstallerCreationTicks,prior.InstallerExit);
     throw new InvalidOperationException("AUTHORITY_INSTALLER_RECOVERY_REQUIRED");
    }
    if(prior!=null&&(prior.Stage=="installer-exited"||prior.Stage=="completed")){
     Need(prior.InstallerExit.HasValue&&prior.InstallerExit.Value==0,"AUTHORITY_INSTALLER_SUCCESS_NOT_OBSERVED");
     string package=Path.Combine(c.StagingRoot,"accepted-"+prior.MetadataSha256,"muse_code_desktop_windows-"+prior.Version+"-full.nupkg");
     using(var recoveryPackage=new MuxCodeUpdateHandles.FileLease(package,2L*1024*1024*1024)){
      Need(recoveryPackage.Hash(false)==prior.PackageSha256,"AUTHORITY_RECOVERY_PACKAGE_CHANGED");
      // Repeat the unchanged complete signed-package, installed-payload and
      // local RELEASES audit. Audit failure preserves installer-exited and its
      // real exit result; no identity promotion or new attempt is permitted.
      VerifyInstalled(package,prior.Version,prior.MainSha256,prior.AsarSha256);
      if(prior.Stage=="installer-exited"){
       operations.Mark("completed",prior.InstallerPid,prior.InstallerCreationTicks,prior.InstallerExit);prior=operations.Read();
      }
     }
    }
    if(prior!=null){
     string currentVersion=prior.Stage=="completed"?prior.Version:prior.BaselineVersion;
     c.MainSha256=prior.Stage=="completed"?prior.MainSha256:prior.BaselineMainSha256;c.AsarSha256=prior.Stage=="completed"?prior.AsarSha256:prior.BaselineAsarSha256;
     c.MainPath=Path.Combine(c.InstallRoot,"app-"+currentVersion,"muxcode.exe");c.AsarPath=Path.Combine(c.InstallRoot,"app-"+currentVersion,@"resources\app.asar");
     installation["installedVersion"]=currentVersion;installation["installedMainSha256"]=c.MainSha256;
    }
   }catch{Dispose();throw;}
  }
  public string ClientSid{get{return c.Sid;}}
  public int ClientSession{get{return c.Session;}}
  public string BridgePath{get{return c.BridgePath;}}
  public string BridgeSha256{get{return c.BridgeSha256;}}
  static string ReadBounded(StreamReader reader,int cap){var buffer=new char[1024];var b=new StringBuilder();int n;while((n=reader.Read(buffer,0,Math.Min(buffer.Length,cap+1-b.Length)))>0){b.Append(buffer,0,n);Need(b.Length<=cap,"AUTHORITY_VALIDATOR_OUTPUT_CAP");}return b.ToString();}
  Dictionary<string,object> Validate(object observation,object input,string packagePath=null){
   string text=input==null?json.Serialize(new{installation=installation,observation=observation}):packagePath==null?json.Serialize(new{installation=installation,observation=observation,input=input}):json.Serialize(new{installation=installation,observation=observation,input=input,packagePath=packagePath,temporaryRoot=Path.Combine(Root,"scratch")});Need(Utf8.GetByteCount(text)<=65536,"AUTHORITY_VALIDATOR_INPUT_CAP");
   return RunValidator(text,packagePath==null?10000:120000);
  }
  Dictionary<string,object> RunValidator(string text,int timeout){
   // The pinned archive dependency uses legacy Buffer construction. Suppress
   // only its known Node deprecation code; other stderr remains a refusal.
   var start=new ProcessStartInfo(c.NodePath,"--disable-warning=DEP0005 \""+c.ValidatorPath+"\""){UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,WorkingDirectory=Path.Combine(Root,"bin"),RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};
   start.EnvironmentVariables.Clear();start.EnvironmentVariables["SystemRoot"]=@"C:\Windows";start.EnvironmentVariables["WINDIR"]=@"C:\Windows";
   using(var child=Process.Start(start)){
    // Fixed pinned worker, no shell, inherited NODE_OPTIONS, PATH, preload or
    // current-directory modules. Both outputs are drained with fixed caps.
    var output=Task.Factory.StartNew(()=>ReadBounded(child.StandardOutput,32768));var error=Task.Factory.StartNew(()=>ReadBounded(child.StandardError,1024));
    child.StandardInput.Write(text);child.StandardInput.Close();
    if(!child.WaitForExit(timeout)){child.Kill();child.WaitForExit(5000);throw new TimeoutException("AUTHORITY_VALIDATOR_TIMEOUT");}
    Need(Task.WaitAll(new Task[]{output,error},2000)&&child.ExitCode==0&&error.Result.Length==0,"AUTHORITY_RELEASE_REFUSED");
    return Obj(json.DeserializeObject(output.Result));
   }
  }
  void VerifyInstalled(string package,string version,string mainHash,string asarHash){
   string target=Path.Combine(c.InstallRoot,"app-"+version);var held=new List<IDisposable>();
   try{
    // Hold the installed MAIN/ASAR first, pinning their ancestors. Every other
    // nonempty installed file is also held against writes and replacement while
    // the same accepted archive parser compares all package payload hashes.
    held.Add(new MuxCodeUpdateHandles.FileLease(Path.Combine(target,"muxcode.exe"),512L*1024*1024));
    held.Add(new MuxCodeUpdateHandles.FileLease(Path.Combine(target,@"resources\app.asar"),2L*1024*1024*1024));
    held.Add(new MuxCodeUpdateHandles.FileLease(Path.Combine(c.InstallRoot,"muxcode.exe"),64L*1024*1024));
    var pending=new Queue<string>();pending.Enqueue(target);int entries=0;
    while(pending.Count>0){foreach(string path in Directory.GetFileSystemEntries(pending.Dequeue())){Need(++entries<=20000,"AUTHORITY_INSTALLED_ENTRY_CAP");var attributes=File.GetAttributes(path);Need((attributes&FileAttributes.ReparsePoint)==0,"AUTHORITY_INSTALLED_LINK");if((attributes&FileAttributes.Directory)!=0){pending.Enqueue(path);continue;}if(new FileInfo(path).Length==0)held.Add(new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read));else held.Add(new MuxCodeUpdateHandles.FileLease(path,4L*1024*1024*1024));}}
    VerifyInstalledReleaseIndex(c.InstallRoot,package,version,held);
    var verified=RunValidator(json.Serialize(new{packagePath=package,version=version,mainSha256=mainHash,installedRoot=target,updaterSha256=Str(installation,"updaterSha256"),temporaryRoot=Path.Combine(Root,"scratch")}),120000);
    Need(Str(verified,"asarSha256")==asarHash&&Number(verified,"installedFiles")>0,"AUTHORITY_INSTALLED_PACKAGE_MISMATCH");
   }finally{for(int i=held.Count-1;i>=0;i--)held[i].Dispose();}
  }
  static void VerifyInstalledReleaseIndex(string installRoot,string package,string version,List<IDisposable> held){
   var expected=new Version(version);bool targetSeen=false;
   foreach(string directory in Directory.GetDirectories(installRoot,"app-*")){
    string suffix=Path.GetFileName(directory).Substring(4);Version found;
    Need((File.GetAttributes(directory)&FileAttributes.ReparsePoint)==0&&Version.TryParse(suffix,out found)&&found.ToString()==suffix&&found.CompareTo(expected)<=0,"AUTHORITY_UNEXPECTED_APP_DIRECTORY");
   }
   string indexPath=Path.Combine(installRoot,@"packages\RELEASES");var index=new MuxCodeUpdateHandles.FileLease(indexPath,65536);held.Add(index);
   byte[] bytes=File.ReadAllBytes(indexPath);Need(Hash(bytes)==index.Hash(false),"AUTHORITY_LOCAL_INDEX_CHANGED");
   string text=Utf8.GetString(bytes);if(text.Length>0&&text[0]=='\ufeff')text=text.Substring(1);
   using(var payload=new MuxCodeUpdateHandles.FileLease(package,2L*1024*1024*1024)){
    string name=Path.GetFileName(package),sha1=payload.Hash(true);var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach(string row in text.Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries)){
     var match=System.Text.RegularExpressions.Regex.Match(row,@"^([A-Fa-f0-9]{40}) (muse_code_desktop_windows-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-full\.nupkg) ([1-9]\d*)$");
     Need(match.Success&&seen.Add(match.Groups[2].Value)&&new Version(match.Groups[3].Value).CompareTo(expected)<=0,"AUTHORITY_LOCAL_INDEX_UNEXPECTED");
     if(match.Groups[2].Value==name){long size;Need(long.TryParse(match.Groups[4].Value,out size)&&size==payload.Length&&match.Groups[1].Value.Equals(sha1,StringComparison.OrdinalIgnoreCase),"AUTHORITY_LOCAL_INDEX_TARGET");targetSeen=true;}
    }
   }
   Need(targetSeen,"AUTHORITY_LOCAL_INDEX_TARGET_MISSING");
  }
  string PolicyPath(){
#if MUXCODE_AUTHORITY_PRODUCTION
   return Path.Combine(Root,"state",PolicyRenewal.ActiveLeaf(state.Read().PolicySha256));
#else
   return Path.Combine(Root,"policy.json");
#endif
  }
#if MUXCODE_AUTHORITY_PRODUCTION
  string ReadHeldPolicy(string file){
   using(var held=new MuxCodeUpdateHandles.FileLease(file,32768)){
    ProtectedRead(file);
    string text=File.ReadAllText(file,Utf8);
    Need(Hash(Utf8.GetBytes(text))==held.Hash(false),"POLICY_RENEWAL_INPUT_CHANGED");
    return text;
   }
  }
  void RenewPolicy(AuthenticatedTime time){
   // This inbox is admin/SYSTEM writable. It is not a stream field, user
   // preference or network route. The request never chooses any file path.
   string proposal=Path.Combine(Root,"policy-renewal.json");
   if(!File.Exists(proposal))return;
   AuthorityState floor=state.Read();
   PolicyRenewal renewal=PolicyRenewal.Parse(ReadHeldPolicy(proposal),json);
   if(!renewal.IsSuccessor(floor))return;
   Validate(new{time=new{earliest=time.Earliest,latest=time.LatestNow(),sequence=floor.TimeSequence},
    policy=new{revision=renewal.Revision,sha256=renewal.BodySha256,envelope=renewal.Envelope},
    witness=new{revision=floor.WitnessRevision,sha256=floor.WitnessSha256}},null);
   renewal.Persist(Path.Combine(Root,"state"),ReadHeldPolicy,ProtectedRead);
   // Monotonic state CAS is the only activation point. A crash before it keeps
   // the old active policy. After it the new held and durable version exists.
   Need(time.LatestNow()<renewal.ExpiresAt,"POLICY_RENEWAL_EXPIRED_BEFORE_COMMIT");
   string before=state.CurrentSha256();long generation=floor.Generation;
   floor.PreviousSha256=before;floor.Generation++;floor.PolicyRevision=renewal.Revision;floor.PolicySha256=renewal.BodySha256;
   Need(state.Commit(generation,before,floor),"POLICY_RENEWAL_STATE_CONFLICT");
  }
#endif
  object Observation(AuthenticatedTime time,string policy,string ledger,AuthorityState current){return new{
   time=new{earliest=time.Earliest,latest=time.LatestNow(),sequence=current.TimeSequence},
   policy=new{revision=current.PolicyRevision,sha256=current.PolicySha256,envelope=policy},
   witness=new{revision=current.WitnessRevision,sha256=current.WitnessSha256},ledgerJson=ledger};}
  void AdvanceTime(AuthenticatedTime time){var current=state.Read();long generation=current.Generation;string digest=state.CurrentSha256();long latest=time.LatestNow();Need(time.Earliest>=current.TimeEarliest&&latest>=current.TimeLatest,"AUTHORITY_TIME_REGRESSION");current.Generation++;current.PreviousSha256=digest;current.TimeSequence++;current.TimeEarliest=time.Earliest;current.TimeLatest=latest;Need(state.Commit(generation,digest,current),"AUTHORITY_TIME_CAS");}
  object Evidence(string challenge,AuthenticatedTime time,string policy){var s=state.Read();return new{challenge=challenge,installationId=c.InstallationId,binding=c.Binding,time=new{earliest=time.Earliest,latest=time.LatestNow(),sequence=s.TimeSequence},policy=new{revision=s.PolicyRevision,sha256=s.PolicySha256,envelope=policy},witness=new{revision=s.WitnessRevision,sha256=s.WitnessSha256}};}
  /** Authenticated read/CAS for the existing synchronous application trust
   * client. A missing/corrupt witness never creates a genesis state. */
  public void Serve(AuthorityPipe channel){
   string raw=channel.Read();var message=Obj(json.DeserializeObject(raw));
   if(message.Count==2&&message.ContainsKey("request")&&message.ContainsKey("signedEnvelope")){ServeApply(channel,message);return;}
   string kind=Str(message,"kind"),challenge=Str(message,"challenge");
   Need(System.Text.RegularExpressions.Regex.IsMatch(challenge,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")&&((kind=="read"||kind=="bootstrap"||kind=="ledger-read")&&message.Count==2||kind=="ledger-commit"&&message.Count==4),"AUTHORITY_RPC_SCHEMA");
   if(kind=="bootstrap"){channel.Write(json.Serialize(new{challenge=challenge,installationId=c.InstallationId,binding=c.Binding,mainPath=c.MainPath,version=Str(installation,"installedVersion"),mainSha256=c.MainSha256,updaterSha256=Str(installation,"updaterSha256"),updaterCertificateSha256=Str(installation,"updaterCertificateSha256"),publisherSignature=Str(installation,"publisherSignature")}));return;}
   var time=Rfc3161Clock.Read();AdvanceTime(time);
#if MUXCODE_AUTHORITY_PRODUCTION
   RenewPolicy(time);
#endif
   string policyPath=PolicyPath();
   using(var held=new MuxCodeUpdateHandles.FileLease(policyPath,32768)){
    ProtectedRead(policyPath);string policy=File.ReadAllText(policyPath,Utf8);Need(Hash(Utf8.GetBytes(policy))==held.Hash(false),"AUTHORITY_POLICY_CHANGED");
    var s=state.Read();Validate(new{time=new{earliest=time.Earliest,latest=time.LatestNow(),sequence=s.TimeSequence},policy=new{revision=s.PolicyRevision,sha256=s.PolicySha256,envelope=policy},witness=new{revision=s.WitnessRevision,sha256=s.WitnessSha256}},null);
    ledger.InitializeInstallerGenesis(time.Earliest);
    if(kind=="read"){channel.Write(json.Serialize(Evidence(challenge,time,policy)));return;}
    string record=kind=="ledger-read"?ledger.Read():ledger.Commit(Str(message,"previousJson"),Str(message,"nextJson"),time.Earliest);
    channel.Write(json.Serialize(new{recordJson=record,evidence=Evidence(challenge,time,policy)}));
   }
  }
  /** One authenticated connection, one prepared parent, one consumption. The
   * caller must retain this connection through the normal shutdown boundary.
   * If it dies, this method never delivers an install authorization. */
  void ServeApply(AuthorityPipe channel,Dictionary<string,object> input){
   int attempt=operations.NextAttempt();
   Need(channel.Peer.Sid==c.Sid&&AuthorityDeployment.IsAuthorizedSession(c.Session,channel.Peer.Session)&&channel.Peer.ImagePath.Equals(c.BridgePath,StringComparison.OrdinalIgnoreCase)&&channel.Peer.ImageSha256==c.BridgeSha256,"AUTHORITY_BRIDGE_IDENTITY");
   var request=Obj(input["request"]);var parent=Obj(request["parent"]);var release=Obj(request["release"]);
   string metadata=Str(release,"metadataSha256"),version=Str(release,"version");Need(Hex(metadata)&&System.Text.RegularExpressions.Regex.IsMatch(version,@"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$"),"AUTHORITY_RELEASE_PATH");
   long pid=Number(parent,"pid");Need(pid>0&&pid<=int.MaxValue&&pid!=channel.Peer.Pid,"AUTHORITY_PARENT_PID");
   string package=Path.Combine(c.StagingRoot,"accepted-"+metadata,"muse_code_desktop_windows-"+version+"-full.nupkg");
   string updater=Path.Combine(c.InstallRoot,"Update.exe");
   using(var main=new ProcessIdentityLease((int)pid,c.Sid,channel.Peer.Session,c.MainPath,c.MainSha256,false,Str(parent,"creationTicks")))
   using(var launcher=new StandardUserProcess(main))
   using(var asar=new MuxCodeUpdateHandles.FileLease(c.AsarPath,2L*1024*1024*1024))
   using(var payload=new MuxCodeUpdateHandles.FileLease(package,2L*1024*1024*1024))
   using(var update=new MuxCodeUpdateHandles.FileLease(updater,64*1024*1024)){
    Need(!AuthorityDeployment.Production || (main.LogonSid!=null && channel.Peer.LogonSid==main.LogonSid),"AUTHORITY_PARENT_LOGON_MISMATCH");
    string packageHash=payload.Hash(false),updaterHash=update.Hash(false);
    Need(asar.Hash(false)==c.AsarSha256&&updaterHash==Str(installation,"updaterSha256")&&packageHash==Str(release,"packageSha256"),"AUTHORITY_INSTALLER_IDENTITY");
    // Early refusal occurs before shutdown. Actual authorization is repeated
    // below after the held kernel process handle signals its actual exit.
    var first=Rfc3161Clock.Read();AdvanceTime(first);Dictionary<string,object> decision;
#if MUXCODE_AUTHORITY_PRODUCTION
    RenewPolicy(first);
#endif
    string policyPath=PolicyPath();
    using(var policyLease=new MuxCodeUpdateHandles.FileLease(policyPath,32768)){
     ProtectedRead(policyPath);string policy=File.ReadAllText(policyPath,Utf8);
     Need(Hash(Utf8.GetBytes(policy))==policyLease.Hash(false),"AUTHORITY_RECORD_CHANGED");
     decision=Validate(Observation(first,policy,ledger.Read(),state.Read()),input,package);
    }
    Need(Number(decision,"packageBytes")==payload.Length&&Str(decision,"packageSha256")==packageHash,"AUTHORITY_PACKAGE_IDENTITY");
    string nextAsar=Str(decision,"asarSha256");Need(Hex(nextAsar),"AUTHORITY_SIGNED_PACKAGE_ASAR");
    string feed=Path.GetDirectoryName(package),releases=Path.Combine(feed,"RELEASES"),entry=payload.Hash(true).ToUpperInvariant()+" "+Path.GetFileName(package)+" "+payload.Length.ToString(System.Globalization.CultureInfo.InvariantCulture)+"\r\n";
    if(!File.Exists(releases)){byte[] bytes=Utf8.GetBytes(entry);using(var f=new FileStream(releases,FileMode.CreateNew,FileAccess.Write,FileShare.None)){f.Write(bytes,0,bytes.Length);f.Flush(true);}}
    using(var index=new MuxCodeUpdateHandles.FileLease(releases,4096)){
    Need(index.ExactText(entry),"AUTHORITY_RELEASES_CONFLICT");launcher.Prepare(updater,feed,c.InstallRoot);
    string digest=Str(decision,"requestSha256");Need(Hex(digest),"AUTHORITY_REQUEST_DIGEST");
    channel.Write(json.Serialize(new{state="prepared-not-authorized",requestSha256=digest}));
    var committed=Obj(json.DeserializeObject(channel.Read()));Need(committed.Count==2&&Str(committed,"state")=="commit-normal-shutdown"&&Str(committed,"requestSha256")==digest,"AUTHORITY_SHUTDOWN_NOT_COMMITTED");
    var watch=Stopwatch.StartNew();while(!main.HasExited&&watch.ElapsedMilliseconds<120000){Need(!channel.Peer.HasExited,"AUTHORITY_BRIDGE_EXITED");Thread.Sleep(20);}Need(main.HasExited,"AUTHORITY_PARENT_EXIT_TIMEOUT");
    // Reacquire current protected policy and profile ledger after exit. A
    // prepared operation cannot borrow a later policy/witness or stale time.
    var fresh=Rfc3161Clock.Read();AdvanceTime(fresh);
#if MUXCODE_AUTHORITY_PRODUCTION
    RenewPolicy(fresh);
#endif
    policyPath=PolicyPath();
    using(var policyLease=new MuxCodeUpdateHandles.FileLease(policyPath,32768)){
     ProtectedRead(policyPath);string policy=File.ReadAllText(policyPath,Utf8);
     Need(Hash(Utf8.GetBytes(policy))==policyLease.Hash(false),"AUTHORITY_RECORD_CHANGED");
     var after=Validate(Observation(fresh,policy,ledger.Read(),state.Read()),input);
     // FileLease has held every file and ancestor without write/delete sharing
     // since the initial complete hashes. No repeated 700-MB hash can age out
     // this final authenticated time sample.
     Need(Str(after,"requestSha256")==digest&&Str(after,"packageSha256")==packageHash&&Number(after,"packageBytes")==payload.Length&&Str(installation,"updaterSha256")==updaterHash,"AUTHORITY_FINAL_IDENTITY");
     Need(fresh.LatestNow()<Number(after,"authorityExpiresAt")&&!channel.Peer.HasExited,"AUTHORITY_FINAL_LIVENESS");
     string operationKey=Hash(Utf8.GetBytes(json.Serialize(new{installation=c.InstallationId,binding=c.Binding,metadata=metadata,package=Str(after,"packageSha256"),witnessRevision=Number(after,"witnessRevision"),witnessSha256=Str(after,"witnessSha256"),attempt=attempt})));
     operations.Begin(new UpdateOperation{Stage="prepared",OperationKey=operationKey,RequestSha256=digest,Version=version,MainSha256=Str(after,"mainSha256"),AsarSha256=nextAsar,PackageSha256=Str(after,"packageSha256"),MetadataSha256=metadata,BaselineVersion=Str(installation,"installedVersion"),BaselineMainSha256=c.MainSha256,BaselineAsarSha256=c.AsarSha256});
     Need(state.ConsumeOnce(operationKey,Number(after,"witnessRevision"),Str(after,"witnessSha256")),"AUTHORITY_ALREADY_CONSUMED_OR_STALE");
     operations.Mark("consumed",0,null,0);
     Need(fresh.LatestNow()<Number(after,"authorityExpiresAt"),"AUTHORITY_CONSUMED_BUT_EXPIRED");
     // The actual parent is already signaled. Release its image and ASAR before
     // the standard-user helper may begin Squirrel's replacement transaction.
     main.Dispose();asar.Dispose();
     // No user-owned permit: the SYSTEM authority creates the process itself
     // with the exact standard token retained before that parent's actual exit.
     Need(fresh.LatestNow()<Number(after,"authorityExpiresAt")&&!channel.Peer.HasExited,"AUTHORITY_ACTUAL_LAUNCH_EXPIRED_OR_DISCONNECTED");
     launcher.Start();operations.Mark("running",launcher.Pid,launcher.CreationTicks,0,channel.Peer.Session,channel.Peer.LogonSid);
     int exit=launcher.Wait(120000);
     // Persist the actual kernel exit result before any fallible payload audit.
     operations.Mark("installer-exited",launcher.Pid,launcher.CreationTicks,exit);
     if(exit!=0){operations.Mark("failed",launcher.Pid,launcher.CreationTicks,exit);throw new InvalidOperationException("AUTHORITY_INSTALLER_RECOVERY_REQUIRED");}
     string targetMain=Path.Combine(c.InstallRoot,"app-"+version,"muxcode.exe"),targetAsar=Path.Combine(c.InstallRoot,"app-"+version,@"resources\app.asar");
     using(var installedMain=new MuxCodeUpdateHandles.FileLease(targetMain,512L*1024*1024))
     using(var installedAsar=new MuxCodeUpdateHandles.FileLease(targetAsar,2L*1024*1024*1024)){
      Need(installedMain.Hash(false)==Str(after,"mainSha256")&&installedAsar.Hash(false)==nextAsar,"AUTHORITY_INSTALLED_IDENTITY_MISMATCH");
      VerifyInstalled(package,version,Str(after,"mainSha256"),nextAsar);
      operations.Mark("completed",launcher.Pid,launcher.CreationTicks,0);
      c.MainPath=targetMain;c.AsarPath=targetAsar;c.MainSha256=Str(after,"mainSha256");c.AsarSha256=nextAsar;installation["installedVersion"]=version;installation["installedMainSha256"]=c.MainSha256;
     }
     channel.Write(json.Serialize(new{state="installed",requestSha256=digest,version=version}));
    }
    }
   }
  }
  public void Dispose(){if(state!=null)state.Dispose();for(int i=pins.Count-1;i>=0;i--)pins[i].Dispose();pins.Clear();}
 }
}
