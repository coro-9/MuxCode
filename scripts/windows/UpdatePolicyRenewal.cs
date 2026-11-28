using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace MuxCode.UpdateTrust {
 internal sealed class PolicyRenewal {
  internal readonly long Revision,ExpiresAt;
  internal readonly string BodySha256,Envelope;
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
  static readonly Regex Digest=new Regex("^[a-f0-9]{64}$",RegexOptions.CultureInvariant);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern bool MoveFileExW(string from,string to,uint flags);
  PolicyRenewal(long revision,long expiresAt,string bodySha256,string envelope) {
   Revision=revision;ExpiresAt=expiresAt;BodySha256=bodySha256;Envelope=envelope;
  }
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  static long Counter(IDictionary<string,object> body,string key) {
   object value;
   Need(body.TryGetValue(key,out value)&&(value is int||value is long),"POLICY_RENEWAL_FIELD");
   long n=Convert.ToInt64(value);Need(n>=0&&n<=9007199254740991L,"POLICY_RENEWAL_COUNTER");return n;
  }
  internal static string ActiveLeaf(string digest) {
   Need(digest!=null&&Digest.IsMatch(digest),"POLICY_RENEWAL_DIGEST");
   return "policy-"+digest+".json";
  }
  internal static PolicyRenewal Parse(string envelope,JavaScriptSerializer json) {
   Need(Utf8.GetByteCount(envelope)<=32768,"POLICY_RENEWAL_SIZE");
   var outer=json.DeserializeObject(envelope) as Dictionary<string,object>;
   Need(outer!=null&&outer.Count==2&&outer.ContainsKey("policy")&&outer["policy"] is string
        &&outer.ContainsKey("signature")&&outer["signature"] is string,"POLICY_RENEWAL_ENVELOPE");
   string encoded=(string)outer["policy"];
   byte[] bytes=Convert.FromBase64String(encoded);
   Need(Convert.ToBase64String(bytes)==encoded&&bytes.Length>0&&bytes.Length<=24576,"POLICY_RENEWAL_BODY");
   var body=json.DeserializeObject(Utf8.GetString(bytes)) as Dictionary<string,object>;
   Need(body!=null,"POLICY_RENEWAL_BODY");
   string hash;
   using(var h=SHA256.Create())hash=BitConverter.ToString(h.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
   return new PolicyRenewal(Counter(body,"revision"),Counter(body,"expiresAt"),hash,envelope);
  }
  internal bool IsSuccessor(AuthorityState floor) {
   // The same candidate can remain in the admin inbox after a successful
   // activation. Old or conflicting revisions cannot change any state.
   if(Revision==floor.PolicyRevision&&BodySha256==floor.PolicySha256)return false;
   Need(Revision==checked(floor.PolicyRevision+1),"POLICY_RENEWAL_EXPECTED_SUCCESSOR");
   return true;
  }
  internal string Persist(string directory,Func<string,string> readProtected,Action<string> assertProtected) {
   string active=Path.Combine(directory,ActiveLeaf(BodySha256));
   if(File.Exists(active)){
    Need(readProtected(active)==Envelope,"POLICY_RENEWAL_ARCHIVE_CONFLICT");
    return active;
   }
   // An interrupted write cannot become the active selection. The protected
   // state only advances after this final, digest-addressed file is durable.
   string pending=Path.Combine(directory,"renewal-"+Guid.NewGuid().ToString("N")+".pending");
   using(var stream=new FileStream(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough)){
    byte[] bytes=Utf8.GetBytes(Envelope);
    stream.Write(bytes,0,bytes.Length);stream.Flush(true);
   }
   assertProtected(pending);
   Need(MoveFileExW(pending,active,8),"POLICY_RENEWAL_DURABLE_RENAME");
   Need(readProtected(active)==Envelope,"POLICY_RENEWAL_ARCHIVE_READBACK");
   return active;
  }
 }
}
