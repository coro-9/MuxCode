using System;using System.IO;using System.Text;using System.Security.AccessControl;using System.Security.Principal;using System.Security.Cryptography;using System.Web.Script.Serialization;using System.Runtime.InteropServices;
namespace MuxCode.UpdateTrust {
 public sealed class UpdateOperation {
#if MUXCODE_AUTHORITY_PRODUCTION
  public int Schema=2,Generation,InstallerPid,InstallerSession;
  public string InstallerLogonSid;
#else
  public int Schema=1,Generation,InstallerPid;
#endif
  public int? InstallerExit;
  public string PreviousSha256,Stage,OperationKey,RequestSha256,Version,MainSha256,AsarSha256,PackageSha256,MetadataSha256,InstallerCreationTicks;
  public string BaselineVersion,BaselineMainSha256,BaselineAsarSha256;
 }
 // One protected operation journal covers consumption AND installer lifetime.
 // Incomplete/ambiguous transactions retain evidence and block another launch.
 public sealed class OperationJournal {
  readonly string root;readonly bool fixture;readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=8192,RecursionLimit=3};
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool MoveFileExW(string from,string to,uint flags);
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  static bool Hex(string s){return s!=null&&System.Text.RegularExpressions.Regex.IsMatch(s,"^[a-f0-9]{64}$");}
  static string Hash(string s){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(Utf8.GetBytes(s))).Replace("-","").ToLowerInvariant();}
  public OperationJournal(string directory):this(directory,false){}
  OperationJournal(string directory,bool test){Need(test||WindowsIdentity.GetCurrent().User.Value=="S-1-5-18","OPERATION_REQUIRES_SYSTEM");fixture=test;root=MuxCodeUpdateHandles.Canonical(directory);Recover();}
#if MUXCODE_COMPONENT_TEST
  public static OperationJournal OpenFixture(string directory){return new OperationJournal(directory,true);}
#endif
  void Protected(string path){if(fixture)return;var acl=File.GetAccessControl(path);string owner=acl.GetOwner(typeof(SecurityIdentifier)).Value;Need(owner=="S-1-5-18"||owner=="S-1-5-32-544","OPERATION_OWNER");foreach(FileSystemAccessRule r in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))if(r.AccessControlType==AccessControlType.Allow)Need(r.IdentityReference.Value=="S-1-5-18"||r.IdentityReference.Value=="S-1-5-32-544","OPERATION_ACL");}
#if MUXCODE_AUTHORITY_PRODUCTION
  const int ExpectedSchema=2;
  static bool BoundSession(UpdateOperation value) {
   return value.InstallerSession>0&&System.Text.RegularExpressions.Regex.IsMatch(value.InstallerLogonSid??"",@"^S-1-5-5-\d+-\d+$");
  }
#else
  const int ExpectedSchema=1;
#endif
  UpdateOperation Decode(string text){var r=json.Deserialize<UpdateOperation>(text);Need(r!=null&&json.Serialize(r)==text&&r.Schema==ExpectedSchema&&r.Generation>=0&&Hex(r.PreviousSha256)&&Hex(r.OperationKey)&&Hex(r.RequestSha256)&&Hex(r.MainSha256)&&Hex(r.AsarSha256)&&Hex(r.PackageSha256)&&Hex(r.MetadataSha256)&&Hex(r.BaselineMainSha256)&&Hex(r.BaselineAsarSha256),"OPERATION_RECORD");Need(System.Text.RegularExpressions.Regex.IsMatch(r.Version??"",@"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")&&System.Text.RegularExpressions.Regex.IsMatch(r.BaselineVersion??"",@"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")&&(r.Stage=="prepared"||r.Stage=="consumed"||r.Stage=="running"||r.Stage=="installer-exited"||r.Stage=="completed"||r.Stage=="failed"||r.Stage=="aborted-before-start"),"OPERATION_STAGE");if(r.Stage=="installer-exited")Need(r.InstallerExit.HasValue&&InstallerIdentity(r),"OPERATION_EXIT_EVIDENCE");
#if MUXCODE_AUTHORITY_PRODUCTION
   if(r.Stage=="running"||r.Stage=="installer-exited"||r.Stage=="completed"||r.Stage=="failed")
    Need(BoundSession(r)&&InstallerIdentity(r),"OPERATION_SESSION_IDENTITY");
   else Need(r.InstallerSession==0&&r.InstallerLogonSid==null,"OPERATION_PRELAUNCH_IDENTITY");
#endif
   return r;
  }
  static bool InstallerIdentity(UpdateOperation r){long ticks;return r.InstallerPid>0&&long.TryParse(r.InstallerCreationTicks,System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out ticks)&&ticks>0&&ticks<=DateTime.MaxValue.Ticks;}
  string ReadText(string name){string p=Path.Combine(root,name);using(var held=new MuxCodeUpdateHandles.FileLease(p,8192)){Protected(p);string raw=File.ReadAllText(p,Utf8);Need(Hash(raw)==held.Hash(false),"OPERATION_CHANGED");Decode(raw);return raw;}}
  static void Transition(UpdateOperation old,UpdateOperation next,string previous){Need(next.PreviousSha256==previous&&next.Generation==(old==null?0:old.Generation+1),"OPERATION_GENERATION");if(old==null){Need(next.Stage=="prepared","OPERATION_FIRST_STAGE");return;}if(next.OperationKey!=old.OperationKey){bool completed=old.Stage=="completed",aborted=old.Stage=="aborted-before-start";Need((completed||aborted)&&next.Stage=="prepared"&&next.BaselineVersion==(completed?old.Version:old.BaselineVersion)&&next.BaselineMainSha256==(completed?old.MainSha256:old.BaselineMainSha256)&&next.BaselineAsarSha256==(completed?old.AsarSha256:old.BaselineAsarSha256),"OPERATION_ACTIVE_CONFLICT");return;}Need(next.RequestSha256==old.RequestSha256&&next.Version==old.Version&&next.MainSha256==old.MainSha256&&next.AsarSha256==old.AsarSha256&&next.PackageSha256==old.PackageSha256&&next.MetadataSha256==old.MetadataSha256&&next.BaselineVersion==old.BaselineVersion&&next.BaselineMainSha256==old.BaselineMainSha256&&next.BaselineAsarSha256==old.BaselineAsarSha256,"OPERATION_IDENTITY_CHANGED");// Old running-to-terminal transitions remain decodable for an already durable
   // legacy operation.pending. New launch/recovery code records the real exit first.
   Need(old.Stage=="prepared"&&(next.Stage=="consumed"||next.Stage=="aborted-before-start")||old.Stage=="consumed"&&next.Stage=="running"||old.Stage=="running"&&(next.Stage=="installer-exited"||next.Stage=="completed"||next.Stage=="failed")||old.Stage=="installer-exited"&&(next.Stage=="completed"||next.Stage=="failed"),"OPERATION_ILLEGAL_TRANSITION");
#if MUXCODE_AUTHORITY_PRODUCTION
   if(old.Stage=="running")Need(next.Stage=="installer-exited","OPERATION_ACTUAL_EXIT_REQUIRED");
   if(BoundSession(old))
    Need(next.InstallerSession==old.InstallerSession&&next.InstallerLogonSid==old.InstallerLogonSid,
         "OPERATION_LOGON_IDENTITY_CHANGED");
#endif
   if(next.Stage=="installer-exited"||old.Stage=="installer-exited"){
    Need(InstallerIdentity(old)&&next.InstallerPid==old.InstallerPid&&next.InstallerCreationTicks==old.InstallerCreationTicks,"OPERATION_INSTALLER_IDENTITY_CHANGED");
    if(old.Stage=="installer-exited")Need(next.InstallerExit==old.InstallerExit&&next.InstallerExit.HasValue&&(next.Stage=="completed"?next.InstallerExit.Value==0:next.InstallerExit.Value!=0),"OPERATION_EXIT_CHANGED_OR_FAILED");
   }
  }
  void Recover(){string pending=Path.Combine(root,"operation.pending");if(!File.Exists(pending))return;string nextText=ReadText("operation.pending"),oldText=File.Exists(Path.Combine(root,"operation.json"))?ReadText("operation.json"):null;Transition(oldText==null?null:Decode(oldText),Decode(nextText),oldText==null?new string('0',64):Hash(oldText));Need(MoveFileExW(pending,Path.Combine(root,"operation.json"),9),"OPERATION_RECOVERY_RENAME");Need(ReadText("operation.json")==nextText,"OPERATION_RECOVERY_READBACK");}
  public UpdateOperation Read(){Recover();return File.Exists(Path.Combine(root,"operation.json"))?Decode(ReadText("operation.json")):null;}
  void Commit(UpdateOperation next){Recover();string old=File.Exists(Path.Combine(root,"operation.json"))?ReadText("operation.json"):null;var prior=old==null?null:Decode(old);next.PreviousSha256=old==null?new string('0',64):Hash(old);next.Generation=prior==null?0:checked(prior.Generation+1);string raw=json.Serialize(next);Decode(raw);Transition(prior,next,next.PreviousSha256);byte[] b=Utf8.GetBytes(raw);string pending=Path.Combine(root,"operation.pending");using(var f=new FileStream(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough)){f.Write(b,0,b.Length);f.Flush(true);}Protected(pending);Recover();Need(ReadText("operation.json")==raw,"OPERATION_COMMIT_READBACK");}
  public int NextAttempt(){var prior=Read();Need(prior==null||prior.Stage=="completed"||prior.Stage=="aborted-before-start","OPERATION_RECOVERY_REQUIRED");return prior==null?0:checked(prior.Generation+1);}
  public void Begin(UpdateOperation next){NextAttempt();Need(next.Stage=="prepared","OPERATION_BEGIN");Commit(next);}
  public void Mark(string stage,int pid,string creation,int? exit,int launchSession=0,string launchLogonSid=null){var r=Read();Need(r!=null,"OPERATION_MISSING");r.Stage=stage;r.InstallerPid=pid;r.InstallerCreationTicks=creation;r.InstallerExit=(stage=="installer-exited"||stage=="completed"||stage=="failed")?exit:null;
#if MUXCODE_AUTHORITY_PRODUCTION
   if(stage=="running"){r.InstallerSession=launchSession;r.InstallerLogonSid=launchLogonSid;}
#endif
   Commit(r);
  }
 }
}
