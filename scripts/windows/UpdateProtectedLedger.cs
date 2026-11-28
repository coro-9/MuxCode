// Full semantic ledger stays behind the same SYSTEM boundary as its witness.
// Raw caller-selected hashes are never accepted as ledger transactions.
using System;using System.IO;using System.Text;using System.Security.Principal;using System.Security.AccessControl;using System.Security.Cryptography;using System.Collections.Generic;using System.Web.Script.Serialization;using System.Runtime.InteropServices;
namespace MuxCode.UpdateTrust {
 public sealed class ProtectedLedger {
  readonly ProtectedState state;readonly string root,binding,initialVersion;readonly bool fixture;
  readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=2048,RecursionLimit=3};
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool MoveFileExW(string from,string to,uint flags);
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  static string Hash(string text){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(Utf8.GetBytes(text))).Replace("-","").ToLowerInvariant();}
  static bool Hex(string s){return s!=null&&System.Text.RegularExpressions.Regex.IsMatch(s,"^[a-f0-9]{64}$");}
  static long Counter(object n){Need((n is int||n is long)&&Convert.ToInt64(n)>=0&&Convert.ToInt64(n)<=9007199254740991L,"LEDGER_COUNTER");return Convert.ToInt64(n);}
  static long[] Version(object value){string s=value as string;Need(s!=null&&System.Text.RegularExpressions.Regex.IsMatch(s,@"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$"),"LEDGER_VERSION");var p=s.Split('.');var n=new long[3];for(int i=0;i<3;i++){Need(long.TryParse(p[i],out n[i])&&n[i]<=9007199254740991L,"LEDGER_VERSION_COUNTER");}return n;}
  static int Compare(object a,object b){var x=Version(a);var y=Version(b);for(int i=0;i<3;i++)if(x[i]!=y[i])return x[i]<y[i]?-1:1;return 0;}
  Dictionary<string,object> Parse(string raw){Need(Utf8.GetByteCount(raw)<=2048,"LEDGER_SIZE");var d=json.DeserializeObject(raw) as Dictionary<string,object>;Need(d!=null&&d.Count==5&&d.ContainsKey("revision")&&d.ContainsKey("binding")&&d.ContainsKey("version")&&d.ContainsKey("metadataSha256")&&d.ContainsKey("clock")&&json.Serialize(d)==raw,"LEDGER_SCHEMA");Counter(d["revision"]);Counter(d["clock"]);Version(d["version"]);Need((string)d["binding"]==binding&&Hex(d["metadataSha256"] as string),"LEDGER_BINDING");return d;}
  void Protected(string path){if(fixture)return;var acl=File.GetAccessControl(path);string owner=acl.GetOwner(typeof(SecurityIdentifier)).Value;Need(owner=="S-1-5-18"||owner=="S-1-5-32-544","LEDGER_OWNER");foreach(FileSystemAccessRule r in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))if(r.AccessControlType==AccessControlType.Allow)Need(r.IdentityReference.Value=="S-1-5-18"||r.IdentityReference.Value=="S-1-5-32-544","LEDGER_ACL");}
  string ReadFile(string name){string p=Path.Combine(root,name);using(var lease=new MuxCodeUpdateHandles.FileLease(p,2048)){Protected(p);string raw=File.ReadAllText(p,Utf8);Need(Hash(raw)==lease.Hash(false),"LEDGER_BYTES_CHANGED");Parse(raw);return raw;}}
  void NewFile(string name,string raw){Parse(raw);string p=Path.Combine(root,name);byte[] b=Utf8.GetBytes(raw);using(var f=new FileStream(p,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough)){f.Write(b,0,b.Length);f.Flush(true);}Protected(p);Need(ReadFile(name)==raw,"LEDGER_NEW_READBACK");}
  void Rename(string from,string to){Need(MoveFileExW(Path.Combine(root,from),Path.Combine(root,to),9),"LEDGER_ATOMIC_RENAME");}
  ProtectedLedger(ProtectedState authority,string directory,string domain,string installed,bool test){state=authority;root=MuxCodeUpdateHandles.Canonical(directory);binding=domain;initialVersion=installed;fixture=test;Version(installed);Need(test||WindowsIdentity.GetCurrent().User.Value=="S-1-5-18","LEDGER_REQUIRES_SYSTEM");Recover();}
  public static ProtectedLedger Open(ProtectedState state,string directory,string binding,string initialVersion){return new ProtectedLedger(state,directory,binding,initialVersion,false);}
#if MUXCODE_COMPONENT_TEST
  public static ProtectedLedger OpenFixture(ProtectedState state,string directory,string binding,string initialVersion){return new ProtectedLedger(state,directory,binding,initialVersion,true);}
#endif
  void Transition(Dictionary<string,object> previous,Dictionary<string,object> next,long now){Need(Counter(next["revision"])==Counter(previous["revision"])+1&&Counter(next["clock"])>=Counter(previous["clock"])&&Counter(next["clock"])<=now&&Compare(next["version"],previous["version"])>=0&&(Compare(next["version"],previous["version"])!=0||(string)next["metadataSha256"]==(string)previous["metadataSha256"]),"LEDGER_SEMANTIC_ROLLBACK");}
  bool Matches(string raw,AuthorityState s){var value=Parse(raw);return Counter(value["revision"])==s.WitnessRevision&&Hash(raw)==s.WitnessSha256;}
  void Recover(){
   var s=state.Read();string file=Path.Combine(root,"ledger.json"),pending=Path.Combine(root,"ledger.pending");
   if(!File.Exists(pending))return;
   string proposed=ReadFile("ledger.pending");var next=Parse(proposed);
   if(File.Exists(file)){string old=ReadFile("ledger.json");Transition(Parse(old),next,s.TimeEarliest);
    if(Matches(proposed,s)){Rename("ledger.pending","ledger.json");Need(ReadFile("ledger.json")==proposed,"LEDGER_RECOVERY_READBACK");return;}
    Need(Matches(old,s),"LEDGER_RECOVERY_WITNESS_CONFLICT");
   }else{
    Need(Counter(next["revision"])==0&&(string)next["version"]==initialVersion&&(string)next["metadataSha256"]==new string('0',64),"LEDGER_GENESIS_RECOVERY");
    if(Matches(proposed,s)){Rename("ledger.pending","ledger.json");return;}
    Need(s.WitnessRevision==-1&&s.WitnessSha256=="absent","LEDGER_GENESIS_WITNESS_CONFLICT");
   }
   // A pre-CAS crash did not commit. Preserve those bytes outside the active
   // journal; do not advance or roll back the authoritative witness.
   string preserved="ledger.uncommitted-"+Hash(proposed)+".json";
   Need(!File.Exists(Path.Combine(root,preserved))&&Directory.GetFiles(root,"ledger.uncommitted-*.json").Length<16,"LEDGER_UNCOMMITTED_PRESERVATION_REQUIRED");Rename("ledger.pending",preserved);
  }
  public string Read(){Recover();string raw=ReadFile("ledger.json");Need(Matches(raw,state.Read()),"LEDGER_WITNESS_CONFLICT");return raw;}
  void CommitBytes(string raw){
   var s=state.Read();string before=state.CurrentSha256();long generation=s.Generation;var r=Parse(raw);
   NewFile("ledger.pending",raw);s.Generation++;s.PreviousSha256=before;s.WitnessRevision=Counter(r["revision"]);s.WitnessSha256=Hash(raw);
   Need(state.Commit(generation,before,s),"LEDGER_NATIVE_CAS_CONFLICT");Rename("ledger.pending","ledger.json");Need(Read()==raw,"LEDGER_COMMIT_READBACK");
  }
  public void InitializeInstallerGenesis(long now){
   Recover();var s=state.Read();if(s.WitnessRevision>=0){Read();return;}
   Need(s.WitnessRevision==-1&&s.WitnessSha256=="absent"&&s.Consumed.Length==0&&!File.Exists(Path.Combine(root,"ledger.json")),"LEDGER_NO_IMPLICIT_RESET");
   var value=new Dictionary<string,object>{{"revision",0},{"binding",binding},{"version",initialVersion},{"metadataSha256",new string('0',64)},{"clock",now}};CommitBytes(json.Serialize(value));
  }
  public string Commit(string previous,string proposed,long now){
   string old=Read();Need(old==previous,"LEDGER_PREVIOUS_CONFLICT");var next=Parse(proposed);Transition(Parse(old),next,now);CommitBytes(proposed);return Read();
  }
 }
}
