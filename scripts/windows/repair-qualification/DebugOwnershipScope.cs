using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace MuxCode.Campaign2Repair
{
    public sealed class DebugScopeEvidence
    {
        public readonly bool BaselineVerified, Active, Poisoned;
        public readonly int EnabledWindows, RestoredWindows;
        internal DebugScopeEvidence(bool baseline, int enabled, int restored, bool active, bool poisoned)
        { BaselineVerified = baseline; EnabledWindows = enabled; RestoredWindows = restored; Active = active; Poisoned = poisoned; }
    }
    public sealed class DebugPrivilegeException : InvalidOperationException
    {
        public readonly string ApiStage;
        public readonly int NativeErrorCode;
        internal DebugPrivilegeException(string code, string stage, int error) : base(code)
        { ApiStage = stage; NativeErrorCode = error; }
    }
    internal sealed class DebugScopeState
    {
        private bool baseline, active, poisoned, enabledThisWindow;
        private int enabled, restored;
        internal void Baseline(bool verified)
        {
            if (baseline || active || poisoned || !verified) { poisoned = true; throw new InvalidOperationException("DEBUG_BASELINE_REFUSED"); }
            baseline = true;
        }
        internal void RequireDisabled()
        {
            if (poisoned) throw new InvalidOperationException("DEBUG_RESTORE_UNVERIFIED");
            if (!baseline || active || enabled != restored) throw new InvalidOperationException("DEBUG_DISABLED_BASELINE_REQUIRED");
        }
        internal void Begin() { RequireDisabled(); active = true; enabledThisWindow = false; }
        internal void Enabled()
        {
            if (!active || poisoned || enabledThisWindow) throw new InvalidOperationException("DEBUG_SCOPE_STATE_REFUSED");
            enabledThisWindow = true; enabled = checked(enabled + 1);
        }
        internal void End(bool disabledVerified)
        {
            if (!active || !disabledVerified) poisoned = true;
            if (active && disabledVerified && enabledThisWindow) restored = checked(restored + 1);
            active = false; enabledThisWindow = false;
        }
        internal void Poison() { poisoned = true; }
        internal DebugScopeEvidence Evidence() { return new DebugScopeEvidence(baseline, enabled, restored, active, poisoned); }
    }

    // Explicit PROCESS-WIDE privilege expansion, not a read-only access right.
    // Only this fixed synchronous ownership check may run while enabled. No
    // caller callbacks, child launch, token duplication or foreign write/VM API.
    // The service has one job thread; its other SCM callback only sets a stop flag.
    public static class DebugOwnershipScope
    {
        private static readonly object Serial = new object();
        private static readonly DebugScopeState State = new DebugScopeState();
        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        internal struct Luid { internal uint Low; internal int High; }
        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        internal struct SinglePrivilege { internal uint Count; internal Luid Id; internal uint Attributes; }
        private static Luid debug;
        [DllImport("kernel32.dll", ExactSpelling = true)] private static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll", ExactSpelling = true)] private static extern IntPtr GetCurrentThread();
        [DllImport("kernel32.dll", ExactSpelling = true)] private static extern void SetLastError(uint error);
        [DllImport("kernel32.dll", ExactSpelling = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)] private static extern bool OpenThreadToken(IntPtr thread, uint access, [MarshalAs(UnmanagedType.Bool)] bool asSelf, out IntPtr token);
        [DllImport("advapi32.dll", EntryPoint = "LookupPrivilegeValueW", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)] private static extern bool LookupPrivilegeValue(IntPtr system, string name, out Luid value);
        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr buffer, uint length, out uint returned);
        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)] private static extern bool AdjustTokenPrivileges(IntPtr token,
            [MarshalAs(UnmanagedType.Bool)] bool disableAll, ref SinglePrivilege state, uint previousBytes, IntPtr previous, IntPtr returned);

        private static DebugPrivilegeException Error(string code, string stage, int native)
        { return new DebugPrivilegeException(code, stage, native); }
        private static void Unimpersonated()
        {
            IntPtr token;
            bool opened = OpenThreadToken(GetCurrentThread(), 8, true, out token);
            int error = Marshal.GetLastWin32Error();
            if (token != IntPtr.Zero) CloseHandle(token);
            if (opened || error != 1008) throw Error("DEBUG_THREAD_CONTEXT_REFUSED", "OPEN_THREAD_TOKEN", opened ? 0 : error);
        }
        private static IntPtr QueryBuffer(IntPtr token, int kind, out uint length)
        {
            uint required;
            bool sized = GetTokenInformation(token, kind, IntPtr.Zero, 0, out required);
            int error = Marshal.GetLastWin32Error();
            if (sized || error != 122 || required < 4 || required > 4096)
                throw Error("DEBUG_TOKEN_BUFFER_REFUSED", "TOKEN_SIZE", sized || error == 122 ? 0 : error);
            IntPtr buffer = Marshal.AllocHGlobal((int)required);
            try
            {
                if (!GetTokenInformation(token, kind, buffer, required, out length))
                    throw Error("DEBUG_TOKEN_QUERY_REFUSED", "TOKEN_QUERY", Marshal.GetLastWin32Error());
                if (length < 4 || length > required) throw Error("DEBUG_TOKEN_BUFFER_REFUSED", "TOKEN_QUERY", 0);
                return buffer;
            }
            catch { Marshal.FreeHGlobal(buffer); throw; }
        }
        private static IntPtr SelfToken()
        {
            Unimpersonated();
            IntPtr token;
            // QUERY + ADJUST_PRIVILEGES on this service's process token ONLY.
            if (!OpenProcessToken(GetCurrentProcess(), 0x0028, out token))
                throw Error("DEBUG_SELF_TOKEN_OPEN_REFUSED", "OPEN_SELF_TOKEN", Marshal.GetLastWin32Error());
            try
            {
                uint length; IntPtr buffer = QueryBuffer(token, 1, out length);
                try
                {
                    string sid;
                    if (!WindowsProcessOwnership.ParseTokenUser(buffer, length, out sid) || sid != "S-1-5-18")
                        throw Error("DEBUG_SYSTEM_TOKEN_REQUIRED", "TOKEN_USER", 0);
                }
                finally { Marshal.FreeHGlobal(buffer); }
                return token;
            }
            catch { CloseHandle(token); throw; }
        }
        private static uint U32(byte[] b, int at)
        { return (uint)(b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24); }
        internal static bool ReadEnabled(byte[] bytes, uint low, int high)
        {
            if (bytes == null || bytes.Length < 4 || bytes.Length > 4096) throw new InvalidOperationException("DEBUG_PRIVILEGE_BUFFER_REFUSED");
            uint count = U32(bytes, 0);
            if (count == 0 || count > 256 || 4L + count * 12L > bytes.Length) throw new InvalidOperationException("DEBUG_PRIVILEGE_BUFFER_REFUSED");
            var seen = new HashSet<ulong>(); bool found = false, enabled = false;
            for (int i = 0; i < (int)count; ++i)
            {
                int offset = 4 + i * 12;
                uint a = U32(bytes, offset), b = U32(bytes, offset + 4), flags = U32(bytes, offset + 8);
                if (!seen.Add(((ulong)b << 32) | a)) throw new InvalidOperationException("DEBUG_PRIVILEGE_DUPLICATE_REFUSED");
                if (a == low && b == unchecked((uint)high))
                {
                    if ((flags & 4) != 0 || (flags & ~0x80000007U) != 0) throw new InvalidOperationException("DEBUG_PRIVILEGE_REMOVED_OR_FLAGS_REFUSED");
                    found = true; enabled = (flags & 2) != 0;
                }
            }
            if (!found) throw new InvalidOperationException("DEBUG_PRIVILEGE_NOT_PRESENT");
            return enabled;
        }
        private static bool Enabled(IntPtr token)
        {
            uint length; IntPtr buffer = QueryBuffer(token, 3, out length);
            try
            {
                byte[] bytes = new byte[length]; Marshal.Copy(buffer, bytes, 0, bytes.Length);
                return ReadEnabled(bytes, debug.Low, debug.High);
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
        private static void SetEnabled(IntPtr token, bool enabled)
        {
            if (Marshal.SizeOf(typeof(SinglePrivilege)) != 16 || Marshal.OffsetOf(typeof(SinglePrivilege), "Id").ToInt32() != 4)
                throw Error("DEBUG_PRIVILEGE_LAYOUT_REFUSED", "PRIVILEGE_LAYOUT", 0);
            var change = new SinglePrivilege { Count = 1, Id = debug, Attributes = enabled ? 2U : 0U };
            SetLastError(0);
            bool adjusted = AdjustTokenPrivileges(token, false, ref change, 0, IntPtr.Zero, IntPtr.Zero);
            int error = Marshal.GetLastWin32Error();
            if (!adjusted || error != 0) throw Error("DEBUG_PRIVILEGE_ADJUST_REFUSED", enabled ? "ENABLE_DEBUG" : "DISABLE_DEBUG", error);
            if (Enabled(token) != enabled) throw Error("DEBUG_PRIVILEGE_READBACK_REFUSED", "PRIVILEGE_READBACK", 0);
        }
        public static void EstablishDisabledBaseline()
        {
            lock (Serial)
            {
                IntPtr token = IntPtr.Zero;
                try
                {
                    if (State.Evidence().BaselineVerified) throw new InvalidOperationException("DEBUG_BASELINE_ALREADY_ESTABLISHED");
                    token = SelfToken();
                    if (!LookupPrivilegeValue(IntPtr.Zero, "SeDebugPrivilege", out debug))
                        throw Error("DEBUG_PRIVILEGE_LOOKUP_REFUSED", "LOOKUP_DEBUG", Marshal.GetLastWin32Error());
                    Enabled(token); // Require the exact privilege to be present, not removed.
                    SetEnabled(token, false); // SCM may have initially enabled it.
                    Unimpersonated();
                    State.Baseline(true);
                }
                catch { State.Poison(); throw; }
                finally { if (token != IntPtr.Zero) CloseHandle(token); }
            }
        }
        public static void AssertDisabled() { lock (Serial) { State.RequireDisabled(); } }
        internal static bool TryDisabled(object serial, DebugScopeState state)
        {
            bool entered = false;
            try
            {
                entered = Monitor.TryEnter(serial, 0);
                if (!entered) return false;
                state.RequireDisabled();
                return true;
            }
            catch { return false; }
            finally { if (entered) Monitor.Exit(serial); }
        }
        // The service entry point must immediately exit its OWN process on false.
        // In particular it must not call Evidence or another blocking logger then.
        public static bool TryAssertDisabledForShutdown() { return TryDisabled(Serial, State); }
        public static DebugScopeEvidence Evidence() { lock (Serial) { return State.Evidence(); } }
        public static OwnershipDecision CheckOwners(string qaSid, int heldDonorPid)
        {
            lock (Serial)
            {
                State.Begin();
                IntPtr token = IntPtr.Zero; OwnershipDecision decision = null; DebugPrivilegeException initialFailure = null;
                try
                {
                    token = SelfToken();
                    if (Enabled(token)) { State.Poison(); throw Error("DEBUG_UNEXPECTED_ENABLED_BASELINE", "PRIVILEGE_READBACK", 0); }
                    SetEnabled(token, true);
                    State.Enabled();
                    // The entire privileged window is this fixed synchronous implementation.
                    // Its foreign handles remain PROCESS_QUERY_LIMITED_INFORMATION / TOKEN_QUERY.
                    decision = WindowsProcessOwnership.Check(qaSid, heldDonorPid);
                    return decision;
                }
                catch (DebugPrivilegeException error) { initialFailure = error; throw; }
                finally
                {
                    bool disabledVerified = false;
                    try
                    {
                        if (token == IntPtr.Zero) throw Error("DEBUG_RESTORE_UNVERIFIED", initialFailure == null ? "OPEN_SELF_TOKEN" : initialFailure.ApiStage, initialFailure == null ? 0 : initialFailure.NativeErrorCode);
                        SetEnabled(token, false);
                        Unimpersonated();
                        disabledVerified = true;
                    }
                    catch (Exception error)
                    {
                        if (decision != null) decision.Dispose();
                        State.Poison();
                        var native = error as DebugPrivilegeException;
                        throw Error("DEBUG_RESTORE_UNVERIFIED", native == null ? "RESTORE_DEBUG" : native.ApiStage, native == null ? 0 : native.NativeErrorCode);
                    }
                    finally
                    {
                        State.End(disabledVerified);
                        if (token != IntPtr.Zero) CloseHandle(token);
                    }
                }
            }
        }
    }
}
