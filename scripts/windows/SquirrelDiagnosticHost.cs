// Dedicated, opt-in diagnostic process only. Never ship this as Update.exe.
using System;using System.IO;using System.Text;using System.Reflection;using System.Collections.Generic;using System.Security.Cryptography;using System.Web.Script.Serialization;using System.Threading;using System.Threading.Tasks;
public static class SquirrelDiagnosticHost {
 const string VendorPin="76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc";
 static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
 public sealed class Pin {public string path,sha256;}
 public sealed class Spec {public int schema;public string mode,vendor,vendorSha256,cwd,destination,reportFile,firstFile;public string[] args;public Pin[] pins;}
 static void Need(bool ok){if(!ok)throw new InvalidOperationException("SQUIRREL_DIAGNOSTIC_INPUT_REFUSED");}
 static string Full(string p){Need(!String.IsNullOrEmpty(p)&&Path.IsPathRooted(p)&&String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase));for(string at=p;at!=null;at=Path.GetDirectoryName(at))if(File.Exists(at)||Directory.Exists(at))Need((File.GetAttributes(at)&FileAttributes.ReparsePoint)==0);return p;}
 static string Hash(Stream f){f.Position=0;using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(f)).Replace("-","").ToLowerInvariant();}
 static void Write(FileStream f,object o){byte[] b=Encoding.UTF8.GetBytes(Json.Serialize(o)+"\n");f.Write(b,0,b.Length);f.Flush(true);}
 static object SafeError(Exception e){while(e is TargetInvocationException&&e.InnerException!=null)e=e.InnerException;return new{type=e.GetType().FullName,hresult="0x"+unchecked((uint)e.HResult).ToString("X8")};}
 public sealed class VendorDomain : MarshalByRefObject {
  public int Run(string[] argv){return SquirrelDiagnosticHost.Main(argv);}
  public override object InitializeLifetimeService(){return null;}
 }
 public static int Main(string[] argv){
  AppDomain vendorDomain=null;FileStream report=null,first=null;var leases=new List<FileStream>();MuxCodeFirstIoFailure scope=null;object terminal=null;int code=70;bool invoked=false;string entry=null;int recorded=0;
  try {
   Need(argv.Length==1);var specFile=Full(argv[0]);Need(new FileInfo(specFile).Length<=65536);var s=Json.Deserialize<Spec>(File.ReadAllText(specFile));Need(s.schema==1&&(s.mode=="inspect"||s.mode=="execute"));
   Full(s.vendor);Full(s.cwd);Full(s.destination);Full(s.reportFile);Full(s.firstFile);Need(s.reportFile!=s.firstFile&&s.args!=null&&s.args.Length<=32&&s.pins!=null&&s.pins.Length>0&&s.pins.Length<=64);
   bool expected=s.vendorSha256==VendorPin&&Path.GetFileName(s.vendor)=="Squirrel.exe";
#if DISPOSABLE_HOST_TEST
   expected=expected||Path.GetFileName(s.vendor)=="TEST_ONLY_VENDOR.exe";
#endif
   Need(expected);foreach(string arg in s.args)Need(arg!=null&&arg.Length<=4096&&!arg.Contains("\0")&&arg!="--signWithParams");
   if(s.mode=="execute")Need(s.args.Length>=2&&s.args[0]=="--releasify");
   var pinned=new HashSet<string>(StringComparer.OrdinalIgnoreCase);bool vendor=false;
   foreach(var pin in s.pins){Full(pin.path);Need(pinned.Add(pin.path));var f=new FileStream(pin.path,FileMode.Open,FileAccess.Read,FileShare.Read);leases.Add(f);Need(Hash(f)==pin.sha256);if(String.Equals(pin.path,s.vendor,StringComparison.OrdinalIgnoreCase)){Need(pin.sha256==s.vendorSha256);vendor=true;}}
   Need(vendor);foreach(string p in Directory.GetFiles(Path.GetDirectoryName(s.vendor)))if(new[]{".exe",".dll",".config"}.ContainsOrdinal(Path.GetExtension(p)))Need(pinned.Contains(p));
   if(AppDomain.CurrentDomain.IsDefaultAppDomain()){
    // ExecuteAssembly in a fresh domain preserves the genuine vendor entry
    // assembly and base directory. Squirrel uses both for Setup/Update.exe.
    var own=Full(typeof(SquirrelDiagnosticHost).Assembly.Location);Need(pinned.Contains(own));
    var settings=new AppDomainSetup {ApplicationBase=Path.GetDirectoryName(s.vendor)};
    vendorDomain=AppDomain.CreateDomain("MuxCodePinnedSquirrel",null,settings);
    var runner=(VendorDomain)vendorDomain.CreateInstanceFromAndUnwrap(own,typeof(VendorDomain).FullName);
    code=runner.Run(argv);
   }else{
   report=new FileStream(s.reportFile,FileMode.CreateNew,FileAccess.Write,FileShare.Read);first=new FileStream(s.firstFile,FileMode.CreateNew,FileAccess.Write,FileShare.Read);
   // Persist the first observation immediately: vendor Environment.Exit or a
   // later masked exception must not depend on a finally block to retain it.
   scope=new MuxCodeFirstIoFailure(s.destination,"squirrel-entrypoint",true,delegate(MuxCodeFirstIoFailure.Observation o){if(Interlocked.Exchange(ref recorded,1)==0)Write(first,o);});
   Environment.CurrentDirectory=s.cwd;var assembly=Assembly.LoadFrom(s.vendor);var method=assembly.EntryPoint;Need(method!=null&&method.IsStatic);var parameters=method.GetParameters();Need(parameters.Length==1&&parameters[0].ParameterType==typeof(string[]));Need(method.ReturnType==typeof(void)||method.ReturnType==typeof(int)||method.ReturnType==typeof(Task)||method.ReturnType==typeof(Task<int>));entry=method.DeclaringType.FullName+"."+method.Name;
   if(s.mode=="inspect"){code=0;}else{invoked=true;Need(method.ReturnType==typeof(void)||method.ReturnType==typeof(int));int returned=AppDomain.CurrentDomain.ExecuteAssembly(s.vendor,s.args);code=method.ReturnType==typeof(void)?Environment.ExitCode:returned;}
   }
  }catch(Exception e){terminal=SafeError(e);code=70;}
  finally {
   if(scope!=null)scope.Dispose();
   try{if(report!=null)Write(report,new{schema=1,invoked=invoked,entryPoint=entry,exitCode=code,terminal=terminal,firstObservedIoException=scope==null?null:scope.First,vendorModified=false,scope="Dedicated host; in-process vendor and workers; first observation is not automatically causal"});}catch{if(code==0)code=74;}
   Close(first,ref code);Close(report,ref code);if(vendorDomain!=null){try{AppDomain.Unload(vendorDomain);}catch{if(code==0)code=74;}}foreach(var f in leases)Close(f,ref code);
  }
  // No raw exception messages, command arguments or private data on stderr.
  if(code!=0)Console.Error.WriteLine("SQUIRREL_DIAGNOSTIC_FAILED_"+code);return code;
 }
 static bool ContainsOrdinal(this string[] values,string x){foreach(string v in values)if(String.Equals(v,x,StringComparison.OrdinalIgnoreCase))return true;return false;}
 static void Close(IDisposable value,ref int code){try{if(value!=null)value.Dispose();}catch{if(code==0)code=74;}}
}
