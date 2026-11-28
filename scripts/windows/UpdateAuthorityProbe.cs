// Qualification harness only. There is deliberately no installer-dispatch operation.
// A passing probe is not a qualified MuxCode provider or an A-to-B update result.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Diagnostics;
using System.ServiceProcess;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Web.Script.Serialization;
using System.Threading;

namespace MuxCode.UpdateTrust {
 public sealed class ProbeConfiguration {
  public int Schema=1,Session;
  public string Sid,ExecutableSha256,InstallationId,Binding,Root;
 }
 public sealed class ProbeMessage {
  public string Kind,Challenge,ParentCreationTicks;
  public int ParentPid;
 }
 public sealed class ProbeService:ServiceBase {
  public const string ServiceId="MuxCodeCampaign2Trust25";
  public const string Root=@"C:\ProgramData\MuxCodeCampaign2Trust25";
  public static readonly string Executable=Path.Combine(Root,@"bin\UpdateAuthorityProbe.exe");
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer{MaxJsonLength=32768,RecursionLimit=8};
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
  Thread worker;
  static void Need(bool value,string code){if(!value)throw new InvalidOperationException(code);}
  static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
  static void Save(string name,object data){byte[] b=Utf8.GetBytes(Json.Serialize(data));using(var f=new FileStream(Path.Combine(Root,"evidence",name),FileMode.CreateNew,FileAccess.Write,FileShare.Read)){f.Write(b,0,b.Length);f.Flush(true);}}
  static ProbeConfiguration Configuration(){
   Need(String.Equals(Process.GetCurrentProcess().MainModule.FileName,Executable,StringComparison.OrdinalIgnoreCase),"PROBE_EXECUTABLE_LOCATION");
   using(var lease=new MuxCodeUpdateHandles.FileLease(Path.Combine(Root,"config.json"),32768)){
    var c=Json.Deserialize<ProbeConfiguration>(File.ReadAllText(Path.Combine(Root,"config.json"),Utf8));
    Need(c!=null&&c.Schema==1&&c.Root==Root&&c.Session>0&&c.InstallationId=="campaign2-trust25", "PROBE_CONFIG");
    using(var self=new MuxCodeUpdateHandles.FileLease(Executable,512*1024*1024))Need(self.Hash(false)==c.ExecutableSha256,"PROBE_BINARY_PIN");
    return c;
   }
  }
  static ProbeMessage Receive(AuthorityPipe channel,string kind){
   string raw=channel.Read();var m=Json.Deserialize<ProbeMessage>(raw);
   Need(m!=null&&Json.Serialize(m)==raw&&m.Kind==kind&&System.Text.RegularExpressions.Regex.IsMatch(m.Challenge??"","^[a-f0-9]{32}$"),"PROBE_MESSAGE");return m;
  }
  static string Challenge(){byte[] b=new byte[16];using(var r=RandomNumberGenerator.Create())r.GetBytes(b);return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
  static void Reply(AuthorityPipe p,string challenge,string status){p.Write(Json.Serialize(new{challenge=challenge,status=status,installerAuthorized=false}));}
  static void Expect(AuthorityPipe p,string challenge,string status){string raw=p.Read();var e=Json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(raw);Need(e.Count==3&&(string)e["challenge"]==challenge&&(string)e["status"]==status&&e["installerAuthorized"] is bool&&!(bool)e["installerAuthorized"],"PROBE_RESPONSE");}
  static void Send(AuthorityPipe p,string kind,string challenge,Process parent){p.Write(Json.Serialize(new ProbeMessage{Kind=kind,Challenge=challenge,ParentPid=parent==null?0:parent.Id,ParentCreationTicks=parent==null?null:parent.StartTime.ToUniversalTime().Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)}));}

  static void RunServer(){
   Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18","PROBE_REQUIRES_SYSTEM");var c=Configuration();AuthorityIdentityAccess.Publish(c.Sid);
   using(var state=ProtectedState.Open(Path.Combine(Root,"state"),c.InstallationId,c.Binding))
   using(var channel=AuthorityPipe.Accept(c.Sid,c.Session,Executable,c.ExecutableSha256,30000)){
    var hello=Receive(channel,"hello");Need(hello.ParentPid==0&&hello.ParentCreationTicks==null,"PROBE_HELLO");
    var time=Rfc3161Clock.Read();var s=state.Read();string digest=state.CurrentSha256();long generation=s.Generation;
    Need(s.WitnessRevision==-1&&s.Consumed.Length==0,"PROBE_NOT_FRESH");
    s.Generation++;s.PreviousSha256=digest;s.WitnessRevision=0;s.WitnessSha256=Hash(Utf8.GetBytes("synthetic-witness:"+c.Binding));s.TimeSequence++;s.TimeEarliest=time.Earliest;s.TimeLatest=time.LatestNow();
    Need(state.Commit(generation,digest,s),"PROBE_FIRST_COMMIT");Reply(channel,hello.Challenge,"protected-time-and-cas");
    var prepare=Receive(channel,"prepare-parent");
    using(var parent=new ProcessIdentityLease(prepare.ParentPid,c.Sid,c.Session,Executable,c.ExecutableSha256,false,prepare.ParentCreationTicks)){
     Need(parent.Pid!=channel.Peer.Pid&&!parent.HasExited,"PROBE_PARENT_NOT_INDEPENDENT");
     // This digest is created by the authority for a harmless component claim.
     // It is not a release manifest or a product update authorization.
     string claim=Hash(Utf8.GetBytes(Json.Serialize(new{binding=c.Binding,pid=parent.Pid,created=parent.CreationTicks,image=parent.ImageSha256,challenge=prepare.Challenge,witness=s.WitnessSha256})));
     Reply(channel,prepare.Challenge,"parent-alive-no-claim");
     var consume=Receive(channel,"consume-after-exit");Need(consume.ParentPid==parent.Pid&&consume.ParentCreationTicks==parent.CreationTicks,"PROBE_PARENT_SUBSTITUTION");
     var watch=Stopwatch.StartNew();while(!parent.HasExited&&watch.ElapsedMilliseconds<15000)Thread.Sleep(20);Need(parent.HasExited,"PROBE_PARENT_DID_NOT_EXIT");
     // Refresh after the actual exit. A pre-exit sample is never an apply permit.
     var after=Rfc3161Clock.Read();var current=state.Read();string before=state.CurrentSha256();long prior=current.Generation;
     Need(after.Earliest>=current.TimeEarliest,"PROBE_TIME_REGRESSION");current.Generation++;current.PreviousSha256=before;current.TimeSequence++;current.TimeEarliest=after.Earliest;current.TimeLatest=after.LatestNow();
     Need(state.Commit(prior,before,current),"PROBE_TIME_COMMIT");
     Need(state.ConsumeOnce(claim,current.WitnessRevision,current.WitnessSha256),"PROBE_CONSUME");Need(!state.ConsumeOnce(claim,current.WitnessRevision,current.WitnessSha256),"PROBE_DUPLICATE");
     Save("SYSTEM_RESULT.json",new{status="REAL_SYSTEM_COMPONENT_BOUNDARY_PASS",sid=WindowsIdentity.GetCurrent().User.Value,clientSid=channel.Peer.Sid,clientSession=channel.Peer.Session,clientIntegrity=channel.Peer.IntegrityRid,queryProcessOwner=AuthorityIdentityAccess.ProcessOwner,queryTokenOwner=AuthorityIdentityAccess.TokenOwner,ownKernelLogonSid=AuthorityIdentityAccess.SelfLogonSid,privateServiceSid=AuthorityIdentityAccess.ServiceSid(),parentPid=parent.Pid,parentCreationTicks=parent.CreationTicks,actualParentExited=parent.HasExited,protectedCas=true,duplicateClaimRefused=true,timePolicy=after.Policy,timeRoot=after.RootSha256,protectedGeneration=state.Read().Generation,claimSha256=claim,installerExecuted=false,productionTrustQualified=false,machineSnapshotRollbackProtected=false});
     Reply(channel,consume.Challenge,"consumed-once-after-real-exit");
     // Keep the authenticated server alive until the client has consumed the reply.
     // This avoids converting normal service teardown into an endpoint-death race.
     var ending=Stopwatch.StartNew();while(!channel.Peer.HasExited&&ending.ElapsedMilliseconds<10000)Thread.Sleep(20);
     Need(channel.Peer.HasExited,"PROBE_CLIENT_DID_NOT_FINISH");
    }
   }
  }
  protected override void OnStart(string[] args){worker=new Thread(()=>{try{RunServer();}catch(Exception e){try{Save("SYSTEM_FAILURE.json",new{status="PROBE_REFUSED",error=e.GetType().FullName,reason=e.Message});}catch{}}finally{Stop();}});worker.IsBackground=true;worker.Start();}
  protected override void OnStop(){}
  static int Client(){
   var c=Configuration();var id=WindowsIdentity.GetCurrent();Need(id.User.Value==c.Sid&&!new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator)&&Process.GetCurrentProcess().SessionId==c.Session,"PROBE_CLIENT_IDENTITY");
   bool denied=false;try{using(var f=File.OpenRead(Path.Combine(Root,@"state\state.json"))){} }catch(UnauthorizedAccessException){denied=true;}Need(denied,"PROBE_STANDARD_USER_READ_STATE_ALLOWED");
   denied=false;try{using(var f=File.Open(Path.Combine(Root,@"state\authority.lock"),FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){} }catch(UnauthorizedAccessException){denied=true;}Need(denied,"PROBE_STANDARD_USER_WRITE_STATE_ALLOWED");
   denied=false;try{using(var f=File.Open(Executable,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){} }catch(UnauthorizedAccessException){denied=true;}Need(denied,"PROBE_STANDARD_USER_WRITE_BINARY_ALLOWED");
   using(var pipe=AuthorityPipe.Connect(Executable,c.ExecutableSha256)){
    AuthorityIdentityAccess.AssertExcessServerRightsDenied(pipe.Peer.Pid);
    string hello=Challenge();Send(pipe,"hello",hello,null);Expect(pipe,hello,"protected-time-and-cas");
    using(var parent=Process.Start(new ProcessStartInfo(Executable,"parent"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true})){
     string prepare=Challenge();Send(pipe,"prepare-parent",prepare,parent);Expect(pipe,prepare,"parent-alive-no-claim");Need(!parent.HasExited,"PROBE_PARENT_EXITED_EARLY");
     string consume=Challenge();Send(pipe,"consume-after-exit",consume,parent);parent.StandardInput.WriteLine("exit");parent.StandardInput.Close();Need(parent.WaitForExit(10000)&&parent.ExitCode==0,"PROBE_PARENT_EXIT");Expect(pipe,consume,"consumed-once-after-real-exit");
    }
   }
   string result=Json.Serialize(new{status="REAL_STANDARD_USER_COMPONENT_BOUNDARY_PASS",sid=id.User.Value,session=Process.GetCurrentProcess().SessionId,protectedStateReadDenied=true,protectedStateWriteDenied=true,protectedBinaryWriteDenied=true,excessProcessRightsDenied=9,excessTokenRightsDenied=10,installerExecuted=false,productionTrustQualified=false});
   string output=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MuxCodeTrust25");Directory.CreateDirectory(output);using(var f=new FileStream(Path.Combine(output,"CLIENT_RESULT.json"),FileMode.CreateNew,FileAccess.Write,FileShare.Read)){byte[] bytes=Utf8.GetBytes(result);f.Write(bytes,0,bytes.Length);f.Flush(true);}Console.WriteLine(result);return 0;
  }
  public static int Main(string[] args){try{
   if(args.Length==1&&args[0]=="parent"){Need(Console.ReadLine()=="exit","PROBE_PARENT_INPUT");return 0;}
   if(args.Length==1&&args[0]=="client")return Client();
   if(args.Length==0){Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18","PROBE_REQUIRES_SYSTEM");ServiceBase.Run(new ProbeService{ServiceName=ServiceId,AutoLog=false,CanStop=true});return 0;}
   throw new InvalidOperationException("PROBE_ARGUMENTS");
  }catch(Exception e){Console.Error.WriteLine(Json.Serialize(new{status="PROBE_REFUSED",error=e.GetType().FullName,reason=e.Message}));return 1;}}
 }
}
