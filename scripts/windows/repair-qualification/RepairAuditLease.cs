// Retain the exact authenticated package and complete audited filesystem view
// through proof-first activation. No authority is derived from this snapshot.
using System;using System.IO;using System.Linq;using System.Collections.Generic;
namespace MuxCode.Campaign2Repair {
 public sealed class RepairAuditLease:IDisposable {
  readonly List<IDisposable> held=new List<IDisposable>();
  readonly List<RepairDataLease> identities=new List<RepairDataLease>();
  readonly Dictionary<string,Tuple<RepairDataLease,string[]>> directories=new Dictionary<string,Tuple<RepairDataLease,string[]>>(StringComparer.OrdinalIgnoreCase);
  public RepairDataLease File(string path,long cap){var lease=new RepairDataLease(path,false,cap,true);held.Add(lease);identities.Add(lease);return lease;}
  public string[] Directory(string path){Tuple<RepairDataLease,string[]> old;if(directories.TryGetValue(path,out old))return old.Item2;var lease=new RepairDataLease(path,true,0,true);held.Add(lease);identities.Add(lease);string[] entries=lease.Entries().OrderBy(p=>p,StringComparer.Ordinal).ToArray();directories.Add(path,Tuple.Create(lease,entries));return entries;}
  public void DirectoryChain(string root,string target){MuxCodeUpdateHandles.Canonical(root);MuxCodeUpdateHandles.Canonical(target);RepairJournal.Need(target==root||target.StartsWith(root+"\\",StringComparison.Ordinal),"REPAIR_AUDIT_DIRECTORY_BOUNDARY");Directory(root);string at=root;foreach(string part in target.Substring(root.Length).Split(new[]{'\\'},StringSplitOptions.RemoveEmptyEntries)){at=Path.Combine(at,part);Directory(at);}}
  public void ExactPackage(string path,string expectedSha256,long expectedBytes){var package=File(path,2L*1024*1024*1024);RepairJournal.Need(package.Length==expectedBytes&&package.Hash()==expectedSha256,"REPAIR_ACCEPTED_PACKAGE_CHANGED");}
  public void AssertStable(){foreach(var item in identities)item.AssertStable();foreach(var item in directories.Values)RepairJournal.Need(item.Item1.Entries().OrderBy(p=>p,StringComparer.Ordinal).SequenceEqual(item.Item2),"REPAIR_AUDIT_INVENTORY_CHANGED");}
  public void Dispose(){for(int i=held.Count-1;i>=0;i--)held[i].Dispose();held.Clear();identities.Clear();directories.Clear();}
 }
}
