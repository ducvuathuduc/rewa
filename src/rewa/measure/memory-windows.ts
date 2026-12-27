// Peak memory and processor time of a program on Windows. Node cannot ask for
// them, so one PowerShell process that lives as long as the measurement
// answers requests: one line in, one line out.
//
//   run  FILE ARGS FOLDER ENVIRONMENT INPUT LIMIT   starts a program, waits, and says its peak
//   tree PID                                        the peak of a running server and all below it
//   time PID                                        the milliseconds that processors have worked for them
//
// Every field is base64. `run` holds the process open, so the peak of a
// program that ends after three milliseconds is exact as well. A launcher such
// as `python` starts the real program: what is alive at one moment is added up.

const CODE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class RewaMemory {
  [StructLayout(LayoutKind.Sequential)]
  struct Counters { public uint size, faults; public UIntPtr peak, now, a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry { public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int priority; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", EntryPoint = "K32GetProcessMemoryInfo")] static extern bool MemoryInfo(IntPtr process, out Counters counters, uint size);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr snapshot, ref Entry entry);

  static long Peak(IntPtr process) {
    Counters c;
    return MemoryInfo(process, out c, (uint)Marshal.SizeOf(typeof(Counters))) ? (long)c.peak.ToUInt64() : 0;
  }

  static long Time(IntPtr process) {
    long created, ended, kernel, user;
    return GetProcessTimes(process, out created, out ended, out kernel, out user) ? (kernel + user) / 10000 : 0;
  }

  static long Of(uint pid, Func<IntPtr, long> what) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return 0;
    try { return what(h); } finally { CloseHandle(h); }
  }

  // Everything that was started below a process and still runs.
  static List<uint> Below(uint root) {
    var parents = new List<KeyValuePair<uint, uint>>();
    IntPtr all = CreateToolhelp32Snapshot(2, 0);
    var e = new Entry();
    e.size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool more = First(all, ref e); more; more = Next(all, ref e)) if (e.pid != 0) parents.Add(new KeyValuePair<uint, uint>(e.pid, e.parent));
    CloseHandle(all);
    var found = new List<uint>();
    var next = new Queue<uint>();
    next.Enqueue(root);
    while (next.Count > 0) {
      uint at = next.Dequeue();
      foreach (var p in parents) if (p.Value == at && p.Key != root && !found.Contains(p.Key)) { found.Add(p.Key); next.Enqueue(p.Key); }
    }
    return found;
  }

  static long Tree(uint root, Func<IntPtr, long> what) {
    long sum = Of(root, what);
    foreach (uint pid in Below(root)) sum += Of(pid, what);
    return sum;
  }

  static long Run(string file, string args, string folder, string environment, byte[] input, int limit) {
    var how = new ProcessStartInfo(file, args) { WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
    how.EnvironmentVariables.Clear();
    foreach (string pair in environment.Split('\\0')) { int at = pair.IndexOf('='); if (at > 0) how.EnvironmentVariables[pair.Substring(0, at)] = pair.Substring(at + 1); }
    using (var p = Process.Start(how)) {
      IntPtr root = p.Handle;
      Background(() => p.StandardOutput.BaseStream.CopyTo(Stream.Null));
      Background(() => p.StandardError.BaseStream.CopyTo(Stream.Null));
      Background(() => { try { p.StandardInput.BaseStream.Write(input, 0, input.Length); } finally { p.StandardInput.Close(); } });
      long most = 0;
      var clock = Stopwatch.StartNew();
      while (!p.WaitForExit(2)) {
        long sum = Peak(root);
        List<uint> below = Below((uint)p.Id);
        foreach (uint pid in below) sum += Of(pid, Peak);
        most = Math.Max(most, sum);
        if (clock.ElapsedMilliseconds <= limit) continue;
        foreach (uint pid in below) Kill(pid);
        Kill((uint)p.Id);
        throw new Exception("it did not end in time");
      }
      return Math.Max(most, Peak(root));
    }
  }

  static void Kill(uint pid) { try { Process.GetProcessById((int)pid).Kill(); } catch (Exception) { } }
  static void Background(Action f) { new Thread(() => { try { f(); } catch (Exception) { } }) { IsBackground = true }.Start(); }
  static byte[] Bytes(string s) { return Convert.FromBase64String(s.Substring(1)); }
  static string Text(string s) { return Encoding.UTF8.GetString(Bytes(s)); }

  public static void Serve() {
    Console.Out.WriteLine("ready");
    for (string line; (line = Console.In.ReadLine()) != null; ) {
      string said;
      try {
        string[] w = line.Split(' ');
        said = (w[0] == "run" ? Run(Text(w[1]), Text(w[2]), Text(w[3]), Text(w[4]), Bytes(w[5]), int.Parse(w[6])) : w[0] == "time" ? Tree(uint.Parse(w[1]), Time) : Tree(uint.Parse(w[1]), Peak)).ToString();
      } catch (Exception e) { said = "! " + e.Message.Replace('\\r', ' ').Replace('\\n', ' '); }
      Console.Out.WriteLine(said);
    }
  }
}`;

/** The PowerShell program: compile the code above, then answer until the input ends. */
export const SCRIPT = `$ErrorActionPreference = 'Stop'
try { Add-Type -TypeDefinition @'${CODE}
'@ } catch { [Console]::Out.WriteLine('! ' + ($_.Exception.Message -replace '\\s+', ' ')); exit 1 }
[RewaMemory]::Serve()`;

/** Arguments as one Windows command line, read back by CommandLineToArgvW (the rules that libuv follows). */
export function commandLine(args: readonly string[]): string {
  return args.map((a) => (a !== "" && !/[\s"]/.test(a) ? a : `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`)).join(" ");
}

/** A field of a request line; the letter in front keeps an empty field visible. */
export const field = (b: string | Buffer): string => `b${Buffer.from(b as string).toString("base64")}`;
