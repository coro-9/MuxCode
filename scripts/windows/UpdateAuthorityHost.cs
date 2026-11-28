// Installer-owned SYSTEM transport and standard-user helper in the same pinned
// executable. Installing/configuring this service requires separate Windows
// authority. Production activation remains disabled in application source.
using System;using System.IO;using System.Text;using System.Diagnostics;using System.ServiceProcess;using System.Security.Principal;using System.Threading;using System.Web.Script.Serialization;using System.Collections.Generic;
namespace MuxCode.UpdateTrust {

 // Diagnostic only: no policy decision consumes this receipt. Only exact fixed
 // guard literals/type names and the caught Win32Exception's own numeric code
 // can leave the catch boundary; never a raw message, stack, path or last-error.
 public static class AuthorityFailureDiagnostic {
  internal static readonly object LogGate=new object();
  static readonly HashSet<string> Codes=new HashSet<string>(new[]{"AUTHORITY_ACTUAL_LAUNCH_EXPIRED_OR_DISCONNECTED","AUTHORITY_ALREADY_CONSUMED_OR_STALE","AUTHORITY_BRIDGE_EXITED","AUTHORITY_BRIDGE_IDENTITY","AUTHORITY_CONFIG","AUTHORITY_CONFIG_CHANGED","AUTHORITY_CONFIG_OWNER","AUTHORITY_CONFIG_WRITABLE","AUTHORITY_CONSUMED_BUT_EXPIRED","AUTHORITY_COUNTER","AUTHORITY_FINAL_IDENTITY","AUTHORITY_FINAL_LIVENESS","AUTHORITY_FIXED_PATHS","AUTHORITY_INSTALLATION","AUTHORITY_INSTALLED_ENTRY_CAP","AUTHORITY_INSTALLED_IDENTITY_MISMATCH","AUTHORITY_INSTALLED_LAYOUT","AUTHORITY_INSTALLED_LINK","AUTHORITY_INSTALLED_PACKAGE_MISMATCH","AUTHORITY_INSTALLED_VERSION","AUTHORITY_INSTALLER_BINDING","AUTHORITY_INSTALLER_IDENTITY","AUTHORITY_INSTALLER_RECOVERY_REQUIRED","AUTHORITY_INSTALLER_SUCCESS_NOT_OBSERVED","AUTHORITY_LOCAL_INDEX_CHANGED","AUTHORITY_LOCAL_INDEX_TARGET","AUTHORITY_LOCAL_INDEX_TARGET_MISSING","AUTHORITY_LOCAL_INDEX_UNEXPECTED","AUTHORITY_OBJECT","AUTHORITY_OPERATION_JOURNAL_MISSING","AUTHORITY_PACKAGE_IDENTITY","AUTHORITY_PARENT_EXIT_TIMEOUT","AUTHORITY_PARENT_PID","AUTHORITY_PIN","AUTHORITY_PIN_MISMATCH","AUTHORITY_POLICY_CHANGED","AUTHORITY_PRIOR_EXIT_UNOBSERVABLE_RECOVERY_REQUIRED","AUTHORITY_PRIOR_INSTALLER_STILL_RUNNING","AUTHORITY_RECORD_CHANGED","AUTHORITY_RECOVERY_PACKAGE_CHANGED","AUTHORITY_RELEASES_CONFLICT","AUTHORITY_RELEASE_PATH","AUTHORITY_RELEASE_REFUSED","AUTHORITY_REQUEST_DIGEST","AUTHORITY_REQUIRES_X64_SYSTEM","AUTHORITY_RPC_SCHEMA","AUTHORITY_SCRATCH_NOT_PRIVATE","AUTHORITY_SCRATCH_OWNER","AUTHORITY_SERVICE_REQUIRES_SYSTEM","AUTHORITY_SESSION_REFUSED","AUTHORITY_SESSION_TIMEOUT","AUTHORITY_SHUTDOWN_NOT_COMMITTED","AUTHORITY_SIGNED_PACKAGE_ASAR","AUTHORITY_START_REFUSED","AUTHORITY_STRING","AUTHORITY_TIME_CAS","AUTHORITY_TIME_REGRESSION","AUTHORITY_UNEXPECTED_APP_DIRECTORY","AUTHORITY_UNSUPPORTED_PUBLISHER_MODE","AUTHORITY_VALIDATOR_INPUT_CAP","AUTHORITY_VALIDATOR_OUTPUT_CAP","AUTHORITY_VALIDATOR_TIMEOUT","CHANNEL_CANCEL_FAILED","CHANNEL_CLIENT_PID","CHANNEL_CONFIG","CHANNEL_CONNECT_DEADLINE","CHANNEL_CONNECT_REFUSED","CHANNEL_CONNECT_TIMEOUT","CHANNEL_CREATION_MISMATCH","CHANNEL_DACL","CHANNEL_EOF","CHANNEL_EXCESS_PROCESS_RIGHTS","CHANNEL_EXCESS_RIGHTS_NOT_ACCESS_DENIED","CHANNEL_EXCESS_TOKEN_RIGHTS","CHANNEL_EXPECTATION","CHANNEL_FIRST_INSTANCE_OR_CREATION_REFUSED","CHANNEL_IMAGE_HASH","CHANNEL_IMAGE_PATH","CHANNEL_INTEGRITY","CHANNEL_INTEGRITY_POLICY","CHANNEL_INTEGRITY_SID","CHANNEL_INTEGRITY_SIZE","CHANNEL_LOGON_ATTRIBUTES","CHANNEL_LOGON_GROUP","CHANNEL_LOGON_QUERY","CHANNEL_LOGON_SID","CHANNEL_LOGON_SIZE","CHANNEL_MESSAGE_SIZE","CHANNEL_PEER_ALREADY_EXITED","CHANNEL_PEER_EXITED","CHANNEL_PEER_EXITED_DURING_READ","CHANNEL_PRIVATE_SERVICE_TOKEN_REQUIRED","CHANNEL_PROCESS_CLOSED","CHANNEL_PROCESS_IMAGE","CHANNEL_PROCESS_OPEN","CHANNEL_PROCESS_TIMES","CHANNEL_QUERY_ACL_CHANGED","CHANNEL_QUERY_GRANT_ALREADY_PRESENT","CHANNEL_QUERY_PROCESS_RIGHT_MISSING","CHANNEL_QUERY_PUBLISH_REQUIRES_SYSTEM","CHANNEL_QUERY_READBACK","CHANNEL_QUERY_SID","CHANNEL_READ_DEADLINE","CHANNEL_READ_TIMEOUT","CHANNEL_SELF_DESCRIPTOR_READ","CHANNEL_SELF_DESCRIPTOR_SIZE","CHANNEL_SELF_LOGON_TOKEN","CHANNEL_SELF_QUERY_GRANT","CHANNEL_SELF_TOKEN_DACL","CHANNEL_SERVER_PID","CHANNEL_SERVER_REQUIRES_SYSTEM","CHANNEL_TOKEN","CHANNEL_TOKEN_INFO","CHANNEL_TOKEN_MISMATCH","CHANNEL_TOKEN_RIGHTS_NOT_ACCESS_DENIED","CHANNEL_UIACCESS","CHANNEL_WAIT_FAILED","CHANNEL_WRITE_TIMEOUT","HELPER_APPLY_SCHEMA","HELPER_ARGUMENTS","HELPER_BINARY_PIN","HELPER_INPUT_CAP","HELPER_INPUT_EOF","HELPER_INSTALL_NOT_COMPLETED","HELPER_LOCATION","HELPER_NOT_PREPARED","HELPER_OBJECT","HELPER_SHUTDOWN_NOT_COMMITTED","HELPER_STANDARD_IDENTITY","HELPER_STRING","LAUNCH_AUTHORITY_PARENT","LAUNCH_CHILD_CREATION","LAUNCH_CHILD_TOKEN","LAUNCH_CREATE_STANDARD_PROCESS","LAUNCH_DUPLICATE_PRIMARY","LAUNCH_ENVIRONMENT_CAP","LAUNCH_EXIT_CODE","LAUNCH_FIXED_UPDATE_PATH","LAUNCH_NOT_PREPARED","LAUNCH_PARENT_OPEN","LAUNCH_PARENT_REUSED","LAUNCH_PARENT_TOKEN","LAUNCH_RECOVERY_EXIT_CODE","LAUNCH_RECOVERY_EXPECTATION","LAUNCH_RECOVERY_PROCESS_REUSED","LAUNCH_RECOVERY_REQUIRES_SYSTEM","LAUNCH_RECOVERY_WAIT_FAILED","LAUNCH_STANDARD_ENVIRONMENT","LAUNCH_STANDARD_TOKEN","LAUNCH_STATE","LAUNCH_STILL_RUNNING_RECOVERY_REQUIRED","LAUNCH_TOKEN_POLICY","LAUNCH_WAIT_STATE","LEDGER_ACL","LEDGER_ATOMIC_RENAME","LEDGER_BINDING","LEDGER_BYTES_CHANGED","LEDGER_COMMIT_READBACK","LEDGER_COUNTER","LEDGER_GENESIS_RECOVERY","LEDGER_GENESIS_WITNESS_CONFLICT","LEDGER_NATIVE_CAS_CONFLICT","LEDGER_NEW_READBACK","LEDGER_NO_IMPLICIT_RESET","LEDGER_OWNER","LEDGER_PREVIOUS_CONFLICT","LEDGER_RECOVERY_READBACK","LEDGER_RECOVERY_WITNESS_CONFLICT","LEDGER_REQUIRES_SYSTEM","LEDGER_SCHEMA","LEDGER_SEMANTIC_ROLLBACK","LEDGER_SIZE","LEDGER_UNCOMMITTED_PRESERVATION_REQUIRED","LEDGER_VERSION","LEDGER_VERSION_COUNTER","LEDGER_WITNESS_CONFLICT","OPERATION_ACL","OPERATION_ACTIVE_CONFLICT","OPERATION_BEGIN","OPERATION_CHANGED","OPERATION_COMMIT_READBACK","OPERATION_EXIT_CHANGED_OR_FAILED","OPERATION_EXIT_EVIDENCE","OPERATION_FIRST_STAGE","OPERATION_GENERATION","OPERATION_IDENTITY_CHANGED","OPERATION_ILLEGAL_TRANSITION","OPERATION_INSTALLER_IDENTITY_CHANGED","OPERATION_MISSING","OPERATION_OWNER","OPERATION_RECORD","OPERATION_RECOVERY_READBACK","OPERATION_RECOVERY_RENAME","OPERATION_RECOVERY_REQUIRED","OPERATION_REQUIRES_SYSTEM","OPERATION_STAGE","SIGNED_TIME_RETRIEVAL_REFUSED","STATE_ALIAS","STATE_BAD_GENESIS","STATE_BINDING","STATE_BOOTSTRAP_ADMIN_REQUIRED","STATE_BOOTSTRAP_NOT_EMPTY","STATE_CANONICAL_OR_SCHEMA","STATE_CLAIMS","STATE_CLAIM_CAP_MIGRATION_REQUIRED","STATE_CLAIM_REGRESSION","STATE_CLOSED","STATE_COMMIT_READBACK","STATE_COMMIT_RENAME","STATE_FLOORS","STATE_FLOOR_REGRESSION","STATE_GENERATION","STATE_HANDLE","STATE_HANDLE_PATH","STATE_IDENTITY","STATE_INHERITANCE","STATE_PATH","STATE_PATH_COMPONENT","STATE_RECOVERY_READBACK","STATE_RECOVERY_RENAME","STATE_REQUEST_HASH","STATE_REQUIRES_SYSTEM","STATE_SHORT_READ","STATE_SIZE","STATE_SIZE_CHANGED","STATE_UNPROTECTED_ACL","STATE_UNPROTECTED_OWNER","STATE_WITNESS","STATE_WITNESS_REGRESSION","TIME_ACCURACY","TIME_BLOB","TIME_BOOT_OR_COUNTER_CHANGE","TIME_CERT_CAP","TIME_CHAIN_LENGTH","TIME_CHAIN_OR_REVOCATION","TIME_CONTEXT","TIME_CONTEXT_BOUNDS","TIME_COUNTER_REGRESSION","TIME_MESSAGE","TIME_NONCE","TIME_POLICY_PIN","TIME_ROOT_PIN","TIME_SAMPLE_EXPIRED","TIME_SCHEMA","TIME_SIGNATURE_DIGEST","TIME_SIGNER_COUNT","TIME_SIGNER_EKU","TIME_TIMEOUT","TIME_UNCERTAINTY","TOKEN_GROUPS_LAYOUT","TOKEN_GROUPS_READ","TOKEN_GROUPS_SID","TOKEN_GROUPS_SIZE","UPDATE_NATIVE_HANDLE_REFUSED"},StringComparer.Ordinal);
  static readonly HashSet<string> Types=new HashSet<string>(new[]{"System.InvalidOperationException","System.TimeoutException","System.IO.IOException","System.IO.InvalidDataException","System.UnauthorizedAccessException","System.ComponentModel.Win32Exception","System.ArgumentException","System.ArgumentNullException","System.ArgumentOutOfRangeException","System.FormatException","System.Security.SecurityException","System.Security.Cryptography.CryptographicException","System.ObjectDisposedException","System.AggregateException","System.NullReferenceException","System.OverflowException","System.NotSupportedException"},StringComparer.Ordinal);
  static string Phase(string value){return value=="AUTHORITY_SESSION_REFUSED"||value=="AUTHORITY_START_REFUSED"||value=="AUTHORITY_SESSION_TIMEOUT"?value:"AUTHORITY_DIAGNOSTIC_REFUSED";}
  // Pure serialization seam: no token, filesystem, process, service or authority
  // access. Public so a non-elevated qualification can verify redaction directly.
  public static string Serialize(Exception error,string phase){
   string code="UNRECOGNIZED_EXCEPTION",type="OTHER_EXCEPTION_TYPE";int? native=null;
   if(error!=null){string candidate=error.Message;if(candidate!=null&&Codes.Contains(candidate))code=candidate;string name=error.GetType().FullName;if(name!=null&&Types.Contains(name))type=name;var win32=error as System.ComponentModel.Win32Exception;if(win32!=null)native=win32.NativeErrorCode;}
   string json=new JavaScriptSerializer{MaxJsonLength=1024,RecursionLimit=4}.Serialize(new{schema=1,phase=Phase(phase),code=code,exceptionType=type,nativeErrorCode=native});
   if(Encoding.UTF8.GetByteCount(json)>1024)throw new InvalidOperationException("AUTHORITY_DIAGNOSTIC_CAP");return json;
  }
  static void ProtectedDirectory(string path){
   if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException("AUTHORITY_DIAGNOSTIC_PATH");
   var acl=Directory.GetAccessControl(path);string owner=acl.GetOwner(typeof(SecurityIdentifier)).Value;
   if(owner!="S-1-5-18"&&owner!="S-1-5-32-544")throw new InvalidOperationException("AUTHORITY_DIAGNOSTIC_OWNER");
   const System.Security.AccessControl.FileSystemRights mutate=System.Security.AccessControl.FileSystemRights.Write|System.Security.AccessControl.FileSystemRights.Delete|System.Security.AccessControl.FileSystemRights.ChangePermissions|System.Security.AccessControl.FileSystemRights.TakeOwnership|System.Security.AccessControl.FileSystemRights.DeleteSubdirectoriesAndFiles;
   foreach(System.Security.AccessControl.FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))if(rule.AccessControlType==System.Security.AccessControl.AccessControlType.Allow&&rule.IdentityReference.Value!="S-1-5-18"&&rule.IdentityReference.Value!="S-1-5-32-544"&&(rule.FileSystemRights&mutate)!=0)throw new InvalidOperationException("AUTHORITY_DIAGNOSTIC_WRITABLE");
  }
  internal static void Record(Exception error,string phase){try{lock(LogGate){
   if(WindowsIdentity.GetCurrent().User.Value!="S-1-5-18")return;
   string directory=Path.Combine(ReleaseAuthority.Root,"evidence");ProtectedDirectory(ReleaseAuthority.Root);ProtectedDirectory(directory);
   string name;using(var self=Process.GetCurrentProcess())name="authority-first-error-"+self.Id.ToString(System.Globalization.CultureInfo.InvariantCulture)+"-"+self.StartTime.ToUniversalTime().Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)+".json";
   byte[] bytes=new UTF8Encoding(false,true).GetBytes(Serialize(error,phase));
   // CreateNew keeps the first observed failure and preserves old receipts.
   // The existing SYSTEM/admin-only directory supplies the inherited file ACL.
   using(var file=new FileStream(Path.Combine(directory,name),FileMode.CreateNew,FileAccess.Write,FileShare.Read)){file.Write(bytes,0,bytes.Length);file.Flush(true);}
  }}catch{/* Diagnostic failure never grants authority or replaces the reply. */}}
  sealed class PrivateDiagnosticException:Exception{public PrivateDiagnosticException(string message):base(message){}}
  public static string SelfCheck(){
   var json=new JavaScriptSerializer{MaxJsonLength=1024,RecursionLimit=4};int checks=0;
   Action<bool> need=ok=>{if(!ok)throw new InvalidOperationException("AUTHORITY_DIAGNOSTIC_SELF_CHECK_FAILED");checks++;};
   Func<Exception,string,Dictionary<string,object>> parse=(error,phase)=>json.Deserialize<Dictionary<string,object>>(Serialize(error,phase));
   var known=parse(new InvalidOperationException("LAUNCH_CHILD_TOKEN"),"AUTHORITY_SESSION_REFUSED");need((string)known["code"]=="LAUNCH_CHILD_TOKEN"&&(string)known["exceptionType"]=="System.InvalidOperationException"&&known["nativeErrorCode"]==null);
   string secret="C:\\private-owner-path\\secret-token";var unknown=parse(new InvalidOperationException(secret),secret);need((string)unknown["code"]=="UNRECOGNIZED_EXCEPTION"&&(string)unknown["phase"]=="AUTHORITY_DIAGNOSTIC_REFUSED"&&!Serialize(new InvalidOperationException(secret),secret).Contains(secret));
   var prefix=parse(new InvalidOperationException("LAUNCH_CHILD_TOKEN: "+secret),"AUTHORITY_SESSION_REFUSED");need((string)prefix["code"]=="UNRECOGNIZED_EXCEPTION");
   var native=parse(new System.ComponentModel.Win32Exception(5,"LAUNCH_CREATE_STANDARD_PROCESS"),"AUTHORITY_SESSION_REFUSED");need(Convert.ToInt32(native["nativeErrorCode"])==5&&(string)native["code"]=="LAUNCH_CREATE_STANDARD_PROCESS"&&(string)native["exceptionType"]=="System.ComponentModel.Win32Exception");
   var custom=parse(new PrivateDiagnosticException(secret),"AUTHORITY_START_REFUSED");need((string)custom["exceptionType"]=="OTHER_EXCEPTION_TYPE"&&(string)custom["code"]=="UNRECOGNIZED_EXCEPTION");
   string large=Serialize(new Exception(new string('x',100000)),null);need(Encoding.UTF8.GetByteCount(large)<=1024&&!large.Contains("xxxx"));
   var missing=parse(null,null);need((string)missing["code"]=="UNRECOGNIZED_EXCEPTION"&&missing["nativeErrorCode"]==null);
   var groups=parse(new InvalidOperationException("TOKEN_GROUPS_LAYOUT"),"AUTHORITY_SESSION_REFUSED");need((string)groups["code"]=="TOKEN_GROUPS_LAYOUT");
   return json.Serialize(new{schema=1,status="HOST_DIAGNOSTIC_SELF_CHECK_PASS",checks=checks,pure=true});
  }
 }

 public sealed class InstalledAuthorityService:ServiceBase {
  volatile bool stopping;Thread thread;
  protected override void OnStart(string[] args){thread=new Thread(Run){IsBackground=true};thread.Start();}
  protected override void OnStop(){stopping=true;}
  void Run(){try{
   using(var authority=new ReleaseAuthority()){
    AuthorityIdentityAccess.Publish(authority.ClientSid);
    while(!stopping){
     AuthorityPipe pipe=null;
     try{pipe=AuthorityPipe.Accept(authority.ClientSid,authority.ClientSession,authority.BridgePath,authority.BridgeSha256,1000);authority.Serve(pipe);
      var ended=Stopwatch.StartNew();while(!pipe.Peer.HasExited&&ended.ElapsedMilliseconds<5000)Thread.Sleep(20);
     }catch(System.TimeoutException error){if(pipe!=null){AuthorityFailureDiagnostic.Record(error,"AUTHORITY_SESSION_TIMEOUT");Record("AUTHORITY_SESSION_TIMEOUT");}}
      catch(Exception error){AuthorityFailureDiagnostic.Record(error,"AUTHORITY_SESSION_REFUSED");Record("AUTHORITY_SESSION_REFUSED");}
     finally{if(pipe!=null)pipe.Dispose();}
    }
   }
  }catch(Exception error){AuthorityFailureDiagnostic.Record(error,"AUTHORITY_START_REFUSED");Record("AUTHORITY_START_REFUSED");}finally{Stop();}}
  static void Record(string code){try{lock(AuthorityFailureDiagnostic.LogGate){string path=Path.Combine(ReleaseAuthority.Root,@"evidence\authority-events.log");if(File.Exists(path)&&new FileInfo(path).Length>=131072)return;File.AppendAllText(path,code+"\n",new UTF8Encoding(false));}}catch{}}
 }
 public static class InstalledAuthorityHost {
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer{MaxJsonLength=32768,RecursionLimit=20};
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  static Dictionary<string,object> Object(object value){var d=value as Dictionary<string,object>;Need(d!=null,"HELPER_OBJECT");return d;}
  static string Text(Dictionary<string,object> o,string key){object v;Need(o.TryGetValue(key,out v)&&v is string,"HELPER_STRING");return (string)v;}
  static string InputLine(){var b=new StringBuilder();for(;;){int c=Console.In.Read();Need(c>=0,"HELPER_INPUT_EOF");if(c==10)break;b.Append((char)c);Need(b.Length<=32768,"HELPER_INPUT_CAP");}return b.ToString();}
  static ReleaseAuthorityConfiguration Config(out MuxCodeUpdateHandles.FileLease held){
   string path=Path.Combine(ReleaseAuthority.Root,"installation.json");held=new MuxCodeUpdateHandles.FileLease(path,32768);
   try{
    // The pinned helper's own expected location is fixed, never caller-selected.
    var c=Json.Deserialize<ReleaseAuthorityConfiguration>(File.ReadAllText(path,new UTF8Encoding(false,true)));
    Need(c!=null&&c.Schema==1&&c.BridgePath==Path.Combine(ReleaseAuthority.Root,@"bin\UpdateAuthorityHost.exe")&&String.Equals(Process.GetCurrentProcess().MainModule.FileName,c.BridgePath,StringComparison.OrdinalIgnoreCase),"HELPER_LOCATION");
    using(var self=new MuxCodeUpdateHandles.FileLease(c.BridgePath,512L*1024*1024))Need(self.Hash(false)==c.BridgeSha256,"HELPER_BINARY_PIN");
    var id=WindowsIdentity.GetCurrent();Need(id.User.Value==c.Sid&&!new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator)&&AuthorityDeployment.IsAuthorizedSession(c.Session,Process.GetCurrentProcess().SessionId),"HELPER_STANDARD_IDENTITY");
    return c;
   }catch{held.Dispose();throw;}
  }
  static int Rpc(ReleaseAuthorityConfiguration c){string input=InputLine();using(var channel=AuthorityPipe.Connect(c.BridgePath,c.BridgeSha256)){channel.Write(input);Console.Write(channel.Read());Console.Out.Flush();}return 0;}
  static int Apply(ReleaseAuthorityConfiguration c){
   string raw=InputLine();var input=Object(Json.DeserializeObject(raw));Need(input.Count==2&&input.ContainsKey("request")&&input.ContainsKey("signedEnvelope"),"HELPER_APPLY_SCHEMA");
   using(var channel=AuthorityPipe.Connect(c.BridgePath,c.BridgeSha256)){
    channel.Write(raw);var prepared=Object(Json.DeserializeObject(channel.Read(150000)));Need(prepared.Count==2&&Text(prepared,"state")=="prepared-not-authorized","HELPER_NOT_PREPARED");string digest=Text(prepared,"requestSha256");
    Console.WriteLine(Json.Serialize(new{state="prepared-not-authorized",requestSha256=digest}));Console.Out.Flush();
    Need(InputLine()=="commit:"+digest,"HELPER_SHUTDOWN_NOT_COMMITTED");
    channel.Write(Json.Serialize(new{state="commit-normal-shutdown",requestSha256=digest}));
    // This helper transports a committed shutdown and the result only. It has
    // no installer-launch API and never receives an executable authorization.
    var completed=Object(Json.DeserializeObject(channel.Read(180000)));
    Need(completed.Count==3&&Text(completed,"state")=="installed"&&Text(completed,"requestSha256")==digest,"HELPER_INSTALL_NOT_COMPLETED");
   }
   return 0;
  }
  public static int Main(string[] args){try{
   if(args.Length==0){Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18","AUTHORITY_SERVICE_REQUIRES_SYSTEM");ServiceBase.Run(new InstalledAuthorityService{ServiceName=AuthorityIdentityAccess.ServiceName,AutoLog=false,CanStop=true});return 0;}
   Need(args.Length==1&&(args[0]=="rpc"||args[0]=="apply"),"HELPER_ARGUMENTS");MuxCodeUpdateHandles.FileLease config;var c=Config(out config);using(config)return args[0]=="rpc"?Rpc(c):Apply(c);
  }catch(Exception){Console.Error.Write("installed-update-authority-refused");return 1;}}
 }
}
