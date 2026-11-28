// Native authenticated local transport. No caller JSON can assert an OS identity.
using System;using System.IO;using System.IO.Pipes;using System.Text;using System.Diagnostics;using System.Security.Principal;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
namespace MuxCode.UpdateTrust {
 // Framework pipe APM completion owns its internal wait handle. Never close
 // it while native completion is pending. Cancel this session's sole pending
 // I/O, let the callback call End exactly once, then close the timed-out pipe.
 // Framework ReadAsync does not cancel an already-pending read on all installed
 // runtimes, so cancellation uses the documented native handle operation.
 internal static class PipeDeadline {
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool CancelIoEx(SafePipeHandle handle,IntPtr overlapped);
  sealed class Result<T>{internal T Value;internal Exception Error;}
  static T Run<T>(PipeStream stream,Func<AsyncCallback,IAsyncResult> begin,Func<IAsyncResult,T> end,int milliseconds,string code){
   var completed=new System.Threading.Tasks.TaskCompletionSource<Result<T>>();
   begin(delegate(IAsyncResult pending){var result=new Result<T>();try{result.Value=end(pending);}catch(Exception e){result.Error=e;}completed.TrySetResult(result);});
   if(!completed.Task.Wait(milliseconds)){
    // A completion racing CancelIoEx can return ERROR_NOT_FOUND. It still
    // must be observed; neither outcome authorizes use after the deadline.
    bool cancelled=CancelIoEx(stream.SafePipeHandle,IntPtr.Zero);int error=cancelled?0:Marshal.GetLastWin32Error();
    bool ended=completed.Task.Wait(1000);stream.Dispose();
    if(!cancelled&&error!=1168)throw new System.ComponentModel.Win32Exception(error,"CHANNEL_CANCEL_FAILED");
    throw new TimeoutException(ended?code:code+"_CANCEL_PENDING");
   }
   var value=completed.Task.GetAwaiter().GetResult();if(value.Error!=null)System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(value.Error).Throw();return value.Value;
  }
  internal static void Connect(NamedPipeServerStream stream,int milliseconds){Run<int>(stream,callback=>stream.BeginWaitForConnection(callback,null),pending=>{stream.EndWaitForConnection(pending);return 0;},milliseconds,"CHANNEL_CONNECT_TIMEOUT");}
  internal static int Read(PipeStream stream,byte[] bytes,int offset,int count,int milliseconds){return Run<int>(stream,callback=>stream.BeginRead(bytes,offset,count,callback,null),stream.EndRead,milliseconds,"CHANNEL_READ_TIMEOUT");}
  internal static void Write(PipeStream stream,byte[] bytes,int milliseconds){Run<int>(stream,callback=>stream.BeginWrite(bytes,0,bytes.Length,callback,null),pending=>{stream.EndWrite(pending);return 0;},milliseconds,"CHANNEL_WRITE_TIMEOUT");}
 }
 // The service publishes ONLY identity-query rights on its own process and
 // private service token. It never changes any other process/token or a label.
 // A service-specific SID is mandatory, preventing use on a shared SYSTEM token.
 internal static class AuthorityDeployment {
#if MUXCODE_AUTHORITY_PRODUCTION
  internal const bool Production=true;
  internal const string Root=@"C:\ProgramData\MuxCodeUpdateAuthority";
  internal const string Service="MuxCodeUpdateAuthority";
  internal const string Pipe="MuxCode.UpdateAuthority.v1";
#else
  internal const bool Production=false;
  internal const string Root=@"C:\ProgramData\MuxCodeCampaign2Trust25";
  internal const string Service="MuxCodeCampaign2Trust25";
  internal const string Pipe="MuxCode.Campaign2.Trust25";
#endif
  internal static bool ValidEnrollmentSession(int value) {
   return Production ? value==0 : value>0;
  }
  internal static bool IsAuthorizedSession(int configured, int authenticated) {
   return ValidEnrollmentSession(configured) && authenticated>0 &&
          (Production || configured==authenticated);
  }
  // Null admission is only the explicit production build's enrolled user mode.
  internal static int? PeerExpectedSession(int configured) {
   if(!ValidEnrollmentSession(configured))throw new InvalidOperationException("CHANNEL_INVALID_ENROLLMENT_SESSION");
   return Production ? (int?)null : configured;
  }
 }
 public static class AuthorityIdentityAccess {
  public const string ServiceName=AuthorityDeployment.Service;public static string ProcessOwner{get;private set;}public static string TokenOwner{get;private set;}public static string SelfLogonSid{get;private set;}
  [DllImport("kernel32.dll")]static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint rights,bool inherit,int pid);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr process,uint rights,out IntPtr token);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetKernelObjectSecurity(IntPtr h,uint info,byte[] descriptor,uint length,out uint needed);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool SetKernelObjectSecurity(IntPtr h,uint info,byte[] descriptor);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int kind,IntPtr value,int length,out int needed);
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  static System.Security.AccessControl.RawSecurityDescriptor Read(IntPtr handle){uint needed;GetKernelObjectSecurity(handle,5,null,0,out needed);Need(needed>0&&needed<=65536,"CHANNEL_SELF_DESCRIPTOR_SIZE");byte[] bytes=new byte[needed];Need(GetKernelObjectSecurity(handle,5,bytes,(uint)bytes.Length,out needed),"CHANNEL_SELF_DESCRIPTOR_READ");return new System.Security.AccessControl.RawSecurityDescriptor(bytes,0);}
  static string Grant(IntPtr handle,SecurityIdentifier client,int mask){
   var before=Read(handle);Need(before.Owner!=null&&(before.Owner.Value=="S-1-5-18"||before.Owner.Value=="S-1-5-32-544"||before.Owner.Value==SelfLogonSid||before.Owner.Value==ServiceSid())&&before.DiscretionaryAcl!=null&&before.DiscretionaryAcl.Count<32,"CHANNEL_SELF_DESCRIPTOR_OWNER:"+(before.Owner==null?"absent":before.Owner.Value));
   var acl=before.DiscretionaryAcl;
   foreach(System.Security.AccessControl.GenericAce ace in acl){var known=ace as System.Security.AccessControl.KnownAce;Need(known==null||known.SecurityIdentifier!=client,"CHANNEL_QUERY_GRANT_ALREADY_PRESENT");}
   acl.InsertAce(acl.Count,new System.Security.AccessControl.CommonAce(System.Security.AccessControl.AceFlags.None,System.Security.AccessControl.AceQualifier.AccessAllowed,mask,client,false,null));
   byte[] updated=new byte[before.BinaryLength];before.GetBinaryForm(updated,0);Need(SetKernelObjectSecurity(handle,4,updated),"CHANNEL_SELF_QUERY_GRANT");
   var after=Read(handle);Need(after.Owner.Value==before.Owner.Value&&after.DiscretionaryAcl.Count==acl.Count,"CHANNEL_QUERY_READBACK");
   for(int index=0;index<acl.Count;index++){byte[] expected=new byte[acl[index].BinaryLength],actual=new byte[after.DiscretionaryAcl[index].BinaryLength];acl[index].GetBinaryForm(expected,0);after.DiscretionaryAcl[index].GetBinaryForm(actual,0);Need(System.Linq.Enumerable.SequenceEqual(expected,actual),"CHANNEL_QUERY_ACL_CHANGED");}return before.Owner.Value;
  }
  public static string ServiceSid(){return ((SecurityIdentifier)new NTAccount("NT SERVICE",ServiceName).Translate(typeof(SecurityIdentifier))).Value;}
  // The logon SID is read from this process's kernel token, never a caller field.
  // SCM-created service token objects may be owned by this exact logon session.
  public static string CurrentLogonSid(){IntPtr token;Need(OpenProcessToken(GetCurrentProcess(),8,out token),"CHANNEL_SELF_LOGON_TOKEN");try{return ReadLogonSid(token);}finally{CloseHandle(token);}}
  internal static string ReadLogonSid(IntPtr token){IntPtr buffer=IntPtr.Zero;try{int length;GetTokenInformation(token,28,IntPtr.Zero,0,out length);Need(length>0&&length<=4096,"CHANNEL_LOGON_SIZE");buffer=Marshal.AllocHGlobal(length);Need(GetTokenInformation(token,28,buffer,length,out length),"CHANNEL_LOGON_QUERY");int offset=IntPtr.Size==8?8:4;Need(length>=offset+IntPtr.Size+4&&Marshal.ReadInt32(buffer)==1,"CHANNEL_LOGON_GROUP");uint attributes=unchecked((uint)Marshal.ReadInt32(buffer,offset+IntPtr.Size));Need((attributes&0xc0000004u)==0xc0000004u&&(attributes&0x10)==0,"CHANNEL_LOGON_ATTRIBUTES");string sid=new SecurityIdentifier(Marshal.ReadIntPtr(buffer,offset)).Value;Need(System.Text.RegularExpressions.Regex.IsMatch(sid,@"^S-1-5-5-\d+-\d+$"),"CHANNEL_LOGON_SID");return sid;}finally{if(buffer!=IntPtr.Zero)Marshal.FreeHGlobal(buffer);}}
  public static void Publish(string clientSid){
   using(var identity=WindowsIdentity.GetCurrent()){
    Need(identity.User.Value=="S-1-5-18","CHANNEL_QUERY_PUBLISH_REQUIRES_SYSTEM");
    string serviceSid=ServiceSid();bool serviceBound=false;foreach(var group in identity.Groups)if(group.Value==serviceSid)serviceBound=true;
    Need(serviceBound,"CHANNEL_PRIVATE_SERVICE_TOKEN_REQUIRED");
   }
   Need(System.Text.RegularExpressions.Regex.IsMatch(clientSid??"",@"^S-1-5-21-\d+-\d+-\d+-\d+$"),"CHANNEL_QUERY_SID");
   SelfLogonSid=CurrentLogonSid();var client=new SecurityIdentifier(clientSid);IntPtr token;
   Need(OpenProcessToken(GetCurrentProcess(),0x00060008,out token),"CHANNEL_SELF_TOKEN_DACL");
   try{TokenOwner=Grant(token,client,8);ProcessOwner=Grant(GetCurrentProcess(),client,0x00101000);}finally{CloseHandle(token);}
  }
  public static void AssertExcessServerRightsDenied(int pid){
   foreach(uint rights in new uint[]{1,2,8,16,32,64,0x200,0x40000,0x80000}){IntPtr extra=OpenProcess(rights,false,pid);if(extra!=IntPtr.Zero){CloseHandle(extra);throw new InvalidOperationException("CHANNEL_EXCESS_PROCESS_RIGHTS");}Need(Marshal.GetLastWin32Error()==5,"CHANNEL_EXCESS_RIGHTS_NOT_ACCESS_DENIED");}
   IntPtr process=OpenProcess(0x1000,false,pid);Need(process!=IntPtr.Zero,"CHANNEL_QUERY_PROCESS_RIGHT_MISSING");
   try{foreach(uint rights in new uint[]{1,2,4,0x10,0x20,0x40,0x80,0x100,0x40000,0x80000}){IntPtr token;if(OpenProcessToken(process,rights,out token)){CloseHandle(token);throw new InvalidOperationException("CHANNEL_EXCESS_TOKEN_RIGHTS");}Need(Marshal.GetLastWin32Error()==5,"CHANNEL_TOKEN_RIGHTS_NOT_ACCESS_DENIED");}}finally{CloseHandle(process);}
  }
 }
 public sealed class ProcessIdentityLease:IDisposable {
  IntPtr handle;MuxCodeUpdateHandles.FileLease image;public readonly int Pid,Session;public readonly string Sid,ImagePath,ImageSha256,CreationTicks,LogonSid;public readonly bool Elevated;public readonly int IntegrityRid;
  [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint rights,bool inherit,int pid);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long created,out long exited,out long kernel,out long user);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageNameW(IntPtr h,uint flags,StringBuilder name,ref int size);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr h,uint rights,out IntPtr token);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr h,int kind,out int value,int size,out int used);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr h,int kind,IntPtr value,int size,out int used);
  [DllImport("advapi32.dll")]static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")]static extern IntPtr GetSidSubAuthority(IntPtr sid,uint index);
  static int Integrity(IntPtr token){int required;GetTokenInformation(token,25,IntPtr.Zero,0,out required);Need(required>0&&required<4096,"CHANNEL_INTEGRITY_SIZE");IntPtr buffer=Marshal.AllocHGlobal(required);try{Need(GetTokenInformation(token,25,buffer,required,out required),"CHANNEL_INTEGRITY");IntPtr sid=Marshal.ReadIntPtr(buffer);byte count=Marshal.ReadByte(GetSidSubAuthorityCount(sid));Need(count>0&&count<=15,"CHANNEL_INTEGRITY_SID");return Marshal.ReadInt32(GetSidSubAuthority(sid,(uint)count-1));}finally{Marshal.FreeHGlobal(buffer);}}
  static void Need(bool b,string code){if(!b)throw new InvalidOperationException(code);}
  public ProcessIdentityLease(int pid,string sid,int? session,string path,string hash,bool elevated,string creationTicks){Pid=pid;Need(pid>0&&sid!=null&&hash!=null&&hash.Length==64,"CHANNEL_EXPECTATION");handle=OpenProcess(0x00101000,false,pid);
   try{Need(handle!=IntPtr.Zero,"CHANNEL_PROCESS_OPEN");long c,e,k,u;Need(GetProcessTimes(handle,out c,out e,out k,out u),"CHANNEL_PROCESS_TIMES");CreationTicks=DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);if(creationTicks!=null)Need(CreationTicks==creationTicks,"CHANNEL_CREATION_MISMATCH");var text=new StringBuilder(1024);int n=1024;Need(QueryFullProcessImageNameW(handle,0,text,ref n),"CHANNEL_PROCESS_IMAGE");ImagePath=text.ToString();Need(String.Equals(ImagePath,path,StringComparison.OrdinalIgnoreCase),"CHANNEL_IMAGE_PATH");IntPtr token;Need(OpenProcessToken(handle,8,out token),"CHANNEL_TOKEN");try{using(var id=new WindowsIdentity(token))Sid=id.User.Value;int s=0,raised=0,used;Need(GetTokenInformation(token,12,out s,4,out used)&&GetTokenInformation(token,20,out raised,4,out used),"CHANNEL_TOKEN_INFO");Session=s;Elevated=raised!=0;IntegrityRid=Integrity(token);if(AuthorityDeployment.Production&&Sid!="S-1-5-18")LogonSid=AuthorityIdentityAccess.ReadLogonSid(token);int uiAccess;Need(GetTokenInformation(token,26,out uiAccess,4,out used)&&uiAccess==0,"CHANNEL_UIACCESS");Need(IntegrityRid==(sid=="S-1-5-18"?0x4000:elevated?0x3000:0x2000),"CHANNEL_INTEGRITY_POLICY");}finally{CloseHandle(token);}Need(Sid==sid&&(session.HasValue?Session==session.Value:AuthorityDeployment.Production&&Session>0&&sid!="S-1-5-18"&&!elevated)&&Elevated==elevated,"CHANNEL_TOKEN_MISMATCH");image=new MuxCodeUpdateHandles.FileLease(ImagePath,512*1024*1024);ImageSha256=image.Hash(false);Need(ImageSha256==hash,"CHANNEL_IMAGE_HASH");Need(!HasExited,"CHANNEL_PEER_ALREADY_EXITED");}catch{Dispose();throw;}}
  public bool HasExited{get{Need(handle!=IntPtr.Zero,"CHANNEL_PROCESS_CLOSED");uint wait=WaitForSingleObject(handle,0);Need(wait==0||wait==258,"CHANNEL_WAIT_FAILED");return wait==0;}}
  public void Dispose(){if(image!=null){image.Dispose();image=null;}if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
 }
 public sealed class AuthorityPipe:IDisposable {
  public const string Name=AuthorityDeployment.Pipe;
  readonly PipeStream pipe;readonly ProcessIdentityLease peer;
  [StructLayout(LayoutKind.Sequential)]struct SecurityAttributes{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string s,uint revision,out IntPtr descriptor,out uint size);
  [DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipeW(string name,uint access,uint mode,uint instances,uint output,uint input,uint timeout,ref SecurityAttributes attributes);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateFileW(string name,uint access,uint share,IntPtr attributes,uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
  static void Need(bool b,string c){if(!b)throw new InvalidOperationException(c);}
  AuthorityPipe(PipeStream p,ProcessIdentityLease identity){pipe=p;peer=identity;}
  public static AuthorityPipe Accept(string clientSid,int session,string clientPath,string clientHash,int milliseconds){Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18","CHANNEL_SERVER_REQUIRES_SYSTEM");Need(System.Text.RegularExpressions.Regex.IsMatch(clientSid??"",@"^S-1-5-21-\d+-\d+-\d+-\d+$")&&AuthorityDeployment.ValidEnrollmentSession(session)&&milliseconds>0&&milliseconds<=30000,"CHANNEL_CONFIG");IntPtr sd;uint size;Need(ConvertStringSecurityDescriptorToSecurityDescriptorW("O:SYG:SYD:P(D;;GA;;;NU)(A;;GA;;;SY)(A;;0x120083;;;"+clientSid+")",1,out sd,out size),"CHANNEL_DACL");SafePipeHandle handle=null;NamedPipeServerStream server=null;
   try{var sa=new SecurityAttributes{Length=Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=sd,Inherit=false};handle=CreateNamedPipeW(@"\\.\pipe\"+Name,3|0x80000|0x40000000,4|2|8,1,32768,32768,0,ref sa);Need(!handle.IsInvalid,"CHANNEL_FIRST_INSTANCE_OR_CREATION_REFUSED");server=new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);handle=null;PipeDeadline.Connect(server,milliseconds);uint pid;Need(GetNamedPipeClientProcessId(server.SafePipeHandle,out pid)&&pid>0&&pid<=int.MaxValue,"CHANNEL_CLIENT_PID");var identity=new ProcessIdentityLease((int)pid,clientSid,AuthorityDeployment.PeerExpectedSession(session),clientPath,clientHash,false,null);return new AuthorityPipe(server,identity);
   }catch{if(server!=null)server.Dispose();if(handle!=null)handle.Dispose();throw;}finally{LocalFree(sd);}}
  public static AuthorityPipe Connect(string serverPath,string serverHash,int timeoutMilliseconds=30000){Need(timeoutMilliseconds>0&&timeoutMilliseconds<=30000,"CHANNEL_CONNECT_DEADLINE");SafePipeHandle handle=null;var readiness=Stopwatch.StartNew();
   for(;;){handle=CreateFileW(@"\\.\pipe\"+Name,0x120083,0,IntPtr.Zero,3,0x40000000|0x100000|0x10000,IntPtr.Zero);if(!handle.IsInvalid)break;int error=Marshal.GetLastWin32Error();handle.Dispose();handle=null;
    // Retry only absence or a busy pipe. Denied access and an authenticated
    // identity mismatch are never treated as transient readiness failures.
    if(error!=2&&error!=231)throw new System.ComponentModel.Win32Exception(error,"CHANNEL_CONNECT_REFUSED");long remaining=timeoutMilliseconds-readiness.ElapsedMilliseconds;if(remaining<=0)throw new TimeoutException("CHANNEL_CONNECT_TIMEOUT");System.Threading.Thread.Sleep((int)Math.Min(100,remaining));}
   NamedPipeClientStream client=null;
   try{client=new NamedPipeClientStream(PipeDirection.InOut,true,true,handle);uint pid;Need(GetNamedPipeServerProcessId(client.SafePipeHandle,out pid)&&pid>0&&pid<=int.MaxValue,"CHANNEL_SERVER_PID");var identity=new ProcessIdentityLease((int)pid,"S-1-5-18",0,serverPath,serverHash,true,null);return new AuthorityPipe(client,identity);}catch{if(client!=null)client.Dispose();else handle.Dispose();throw;}}
  public ProcessIdentityLease Peer{get{return peer;}}
  byte[] ReadExact(int size,Stopwatch deadline,int milliseconds){var b=new byte[size];int at=0;while(at<size){long remaining=milliseconds-deadline.ElapsedMilliseconds;if(remaining<=0){pipe.Dispose();throw new TimeoutException("CHANNEL_READ_TIMEOUT");}int got=PipeDeadline.Read(pipe,b,at,size-at,(int)remaining);Need(got>0,"CHANNEL_EOF");at+=got;}return b;}
  public string Read(int milliseconds=30000){Need(milliseconds>0&&milliseconds<=180000,"CHANNEL_READ_DEADLINE");var deadline=Stopwatch.StartNew();Need(!peer.HasExited,"CHANNEL_PEER_EXITED");int count=BitConverter.ToInt32(ReadExact(4,deadline,milliseconds),0);Need(count>0&&count<=32768,"CHANNEL_MESSAGE_SIZE");string result=new UTF8Encoding(false,true).GetString(ReadExact(count,deadline,milliseconds));Need(!peer.HasExited,"CHANNEL_PEER_EXITED_DURING_READ");return result;}
  public void Write(string text){Need(!peer.HasExited,"CHANNEL_PEER_EXITED");byte[] b=new UTF8Encoding(false,true).GetBytes(text);Need(b.Length>0&&b.Length<=32768,"CHANNEL_MESSAGE_SIZE");var frame=new byte[b.Length+4];Buffer.BlockCopy(BitConverter.GetBytes(b.Length),0,frame,0,4);Buffer.BlockCopy(b,0,frame,4,b.Length);PipeDeadline.Write(pipe,frame,30000);pipe.Flush();}
  public void Dispose(){pipe.Dispose();peer.Dispose();}
 }
}
