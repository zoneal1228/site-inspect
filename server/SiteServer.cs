// McKinley Facilities home sync server: a small HTTP server for Windows PowerShell 5.1
// (compiled at startup with Add-Type, so nothing needs installing).
// It listens on 127.0.0.1 only; Tailscale Serve publishes it over HTTPS to your tailnet.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class SiteServer
{
    static string Data, Key, Web, LogFile;
    static readonly object LogLock = new object();
    static readonly object WriteLock = new object();
    static readonly Regex IdRx = new Regex("^[A-Za-z0-9_-]{1,80}$");
    static readonly Regex UpdRx = new Regex("\"_v\"\\s*:\\s*(\\d+)");
    static readonly Regex SigRx = new Regex("\"photoSig\"\\s*:\\s*\"([^\"]*)\"");
    static readonly string[] Kinds = { "insp", "items", "projects", "updates", "vendors", "checklists" };
    const int MaxBody = 40 * 1024 * 1024;

    public static void Run(string dataDir, string key, string webDir, int port)
    {
        Data = dataDir; Key = key; Web = webDir;
        LogFile = Path.Combine(Path.GetDirectoryName(dataDir.TrimEnd('\\')), "server.log");
        var l = new TcpListener(IPAddress.Loopback, port);
        l.Start();
        Log("Started on 127.0.0.1:" + port + ", data in " + Data);
        while (true)
        {
            TcpClient c = l.AcceptTcpClient();
            ThreadPool.QueueUserWorkItem(Handle, c);
        }
    }

    public static void Log(string msg)
    {
        try
        {
            lock (LogLock)
            {
                if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 2 * 1024 * 1024)
                    File.Delete(LogFile);
                File.AppendAllText(LogFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + msg + "\r\n");
            }
        }
        catch { }
    }

    class Req { public string Method, Path, Query; public Dictionary<string, string> H = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase); public byte[] Body = new byte[0]; }

    static void Handle(object o)
    {
        var client = (TcpClient)o;
        try
        {
            client.ReceiveTimeout = 30000; client.SendTimeout = 30000;
            var s = client.GetStream();
            Req r = Read(s);
            if (r == null) return;
            try { Route(r, s); }
            catch (Exception e) { Log("Error " + r.Method + " " + r.Path + ": " + e.Message); Send(s, 500, "application/json", J("{\"error\":\"server error\"}")); }
        }
        catch (Exception e) { Log("Connection error: " + e.Message); }
        finally { try { client.Close(); } catch { } }
    }

    static Req Read(NetworkStream s)
    {
        var head = new MemoryStream();
        int b; uint last4 = 0;
        while (last4 != 0x0D0A0D0A)
        {
            b = s.ReadByte();
            if (b < 0) return null;
            head.WriteByte((byte)b);
            if (head.Length > 65536) return null;
            last4 = (last4 << 8) | (uint)b;
        }
        string[] lines = Encoding.ASCII.GetString(head.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
        string[] first = lines[0].Split(' ');
        if (first.Length < 2) return null;
        var r = new Req { Method = first[0].ToUpperInvariant() };
        string target = first[1];
        int q = target.IndexOf('?');
        r.Path = Uri.UnescapeDataString(q < 0 ? target : target.Substring(0, q));
        r.Query = q < 0 ? "" : target.Substring(q + 1);
        for (int i = 1; i < lines.Length; i++)
        {
            int c = lines[i].IndexOf(':');
            if (c > 0) r.H[lines[i].Substring(0, c).Trim()] = lines[i].Substring(c + 1).Trim();
        }
        string cl;
        if (r.H.TryGetValue("Content-Length", out cl))
        {
            int len = int.Parse(cl);
            if (len < 0 || len > MaxBody) throw new Exception("body too large");
            r.Body = new byte[len];
            int got = 0;
            while (got < len) { int n = s.Read(r.Body, got, len - got); if (n <= 0) return null; got += n; }
        }
        return r;
    }

    static byte[] J(string s) { return Encoding.UTF8.GetBytes(s); }

    static void Send(NetworkStream s, int code, string type, byte[] body)
    {
        string reason = code == 200 ? "OK" : code == 204 ? "No Content" : code == 401 ? "Unauthorized" : code == 404 ? "Not Found" : code == 503 ? "Service Unavailable" : code == 400 ? "Bad Request" : "Error";
        var h = new StringBuilder();
        h.Append("HTTP/1.1 ").Append(code).Append(' ').Append(reason).Append("\r\n");
        h.Append("Access-Control-Allow-Origin: *\r\n");
        h.Append("Access-Control-Allow-Headers: X-Key, Content-Type\r\n");
        h.Append("Access-Control-Allow-Methods: GET, PUT, DELETE, OPTIONS\r\n");
        h.Append("Access-Control-Max-Age: 86400\r\n");
        h.Append("Cache-Control: no-store\r\n");
        if (type != null) h.Append("Content-Type: ").Append(type).Append("\r\n");
        h.Append("Content-Length: ").Append(body == null ? 0 : body.Length).Append("\r\n");
        h.Append("Connection: close\r\n\r\n");
        byte[] hb = Encoding.ASCII.GetBytes(h.ToString());
        s.Write(hb, 0, hb.Length);
        if (body != null && body.Length > 0) s.Write(body, 0, body.Length);
        s.Flush();
    }

    static bool KeyOk(Req r)
    {
        string k;
        if (!r.H.TryGetValue("X-Key", out k))
        {
            k = null;
            foreach (string p in r.Query.Split('&'))
                if (p.StartsWith("key=")) k = Uri.UnescapeDataString(p.Substring(4));
        }
        if (k == null || k.Length != Key.Length) return false;
        int diff = 0;
        for (int i = 0; i < k.Length; i++) diff |= k[i] ^ Key[i];
        return diff == 0;
    }

    static string Dir(string sub) { string d = Path.Combine(Data, sub); Directory.CreateDirectory(d); return d; }

    static string Esc(string s) { return s.Replace("\\", "\\\\").Replace("\"", "\\\""); }

    static void WriteAtomic(string path, byte[] bytes)
    {
        string tmp = path + ".tmp";
        File.WriteAllBytes(tmp, bytes);
        if (File.Exists(path)) File.Replace(tmp, path, null); else File.Move(tmp, path);
    }

    static void ToTrash(string path, string kind)
    {
        if (!File.Exists(path)) return;
        string dest = Path.Combine(Dir(Path.Combine("trash", kind)), Path.GetFileName(path));
        if (File.Exists(dest)) File.Delete(dest);
        File.Move(path, dest);
    }

    static void Route(Req r, NetworkStream s)
    {
        if (r.Method == "OPTIONS") { Send(s, 204, null, null); return; }

        // The viewer page (no data in it; it asks for the key).
        if (r.Method == "GET" && (r.Path == "/" || r.Path == "/index.html"))
        {
            string f = Path.Combine(Web, "viewer.html");
            Send(s, 200, "text/html; charset=utf-8", File.Exists(f) ? File.ReadAllBytes(f) : J("McKinley Facilities server is running."));
            return;
        }
        if (!r.Path.StartsWith("/api/")) { Send(s, 404, "text/plain", J("Not found")); return; }
        if (!KeyOk(r)) { Send(s, 401, "application/json", J("{\"error\":\"wrong key\"}")); return; }
        if (!Directory.Exists(Path.GetPathRoot(Data)) || !Directory.Exists(Data))
        {
            Send(s, 503, "application/json", J("{\"error\":\"storage drive not connected\"}"));
            return;
        }

        string[] p = r.Path.Substring(5).Split('/');
        string what = p[0];

        if (what == "health" && r.Method == "GET")
        {
            Send(s, 200, "application/json", J("{\"ok\":true,\"app\":\"site-inspect-server\",\"version\":2,\"files\":true}"));
            return;
        }

        if (what == "manifest" && r.Method == "GET")
        {
            var sb = new StringBuilder("{");
            foreach (string kind in Kinds)
            {
                sb.Append('"').Append(kind).Append("\":{");
                bool first = true;
                foreach (string f in Directory.GetFiles(Dir(kind), "*.json"))
                {
                    string txt = File.ReadAllText(f);
                    Match m = UpdRx.Match(txt), sg = SigRx.Match(txt);
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append('"').Append(Esc(Path.GetFileNameWithoutExtension(f))).Append("\":{\"u\":").Append(m.Success ? m.Groups[1].Value : "0");
                    if (sg.Success) sb.Append(",\"s\":\"").Append(Esc(sg.Groups[1].Value)).Append('"');
                    sb.Append('}');
                }
                sb.Append("},");
            }
            sb.Append("\"trash\":[");
            bool f1 = true;
            foreach (string kind in Kinds)
                foreach (string f in Directory.GetFiles(Dir(Path.Combine("trash", kind)), "*.json"))
                {
                    if (!f1) sb.Append(',');
                    f1 = false;
                    sb.Append('"').Append(Esc(Path.GetFileNameWithoutExtension(f))).Append('"');
                }
            sb.Append("]}");
            Send(s, 200, "application/json", J(sb.ToString()));
            return;
        }

        if (what == "rec" && p.Length == 3 && Array.IndexOf(Kinds, p[1]) >= 0 && IdRx.IsMatch(p[2]))
        {
            string kind = p[1];
            p = new[] { what, p[2] };
            string file = Path.Combine(Dir(kind), p[1] + ".json");
            lock (WriteLock)
            {
                if (r.Method == "GET")
                {
                    if (File.Exists(file)) Send(s, 200, "application/json", File.ReadAllBytes(file));
                    else Send(s, 404, "application/json", J("{\"error\":\"not found\"}"));
                    return;
                }
                if (r.Method == "PUT")
                {
                    string txt = Encoding.UTF8.GetString(r.Body).Trim();
                    if (!txt.StartsWith("{") || !txt.EndsWith("}")) { Send(s, 400, "application/json", J("{\"error\":\"bad json\"}")); return; }
                    WriteAtomic(file, r.Body);
                    string trashed = Path.Combine(Data, "trash", kind, p[1] + ".json");
                    if (File.Exists(trashed)) File.Delete(trashed);
                    if (kind == "items" || kind == "updates" || kind == "projects")
                    {
                        // Drop attached files beyond the record's current count (none listed means none kept).
                        Match fc = Regex.Match(txt, "\"fileCount\"\\s*:\\s*(\\d+)");
                        int nf = fc.Success ? int.Parse(fc.Groups[1].Value) : 0;
                        foreach (string fp in Directory.GetFiles(Dir("files"), p[1] + "-*"))
                        {
                            int idx;
                            string tail = Path.GetFileName(fp).Substring(p[1].Length + 1);
                            int cut = tail.IndexOf("__");
                            if (cut > 0 && int.TryParse(tail.Substring(0, cut), out idx) && idx >= nf) File.Delete(fp);
                        }
                        // Drop photos beyond the item's current count.
                        Match pc = Regex.Match(txt, "\"photoCount\"\\s*:\\s*(\\d+)");
                        if (pc.Success)
                        {
                            int n = int.Parse(pc.Groups[1].Value);
                            foreach (string ph in Directory.GetFiles(Dir("photos"), p[1] + "-*.jpg"))
                            {
                                int idx;
                                string tail = Path.GetFileNameWithoutExtension(ph).Substring(p[1].Length + 1);
                                if (int.TryParse(tail, out idx) && idx >= n) File.Delete(ph);
                            }
                        }
                    }
                    Send(s, 200, "application/json", J("{\"ok\":true}"));
                    return;
                }
                if (r.Method == "DELETE")
                {
                    // Deleted on the phone: kept in data\trash on the PC, never erased.
                    ToTrash(file, kind);
                    if (kind == "items" || kind == "updates" || kind == "projects")
                    {
                        foreach (string ph in Directory.GetFiles(Dir("photos"), p[1] + "-*.jpg")) ToTrash(ph, "photos");
                        foreach (string fp in Directory.GetFiles(Dir("files"), p[1] + "-*")) ToTrash(fp, "files");
                    }
                    Send(s, 200, "application/json", J("{\"ok\":true}"));
                    return;
                }
            }
        }

        if (what == "photo" && p.Length == 3 && IdRx.IsMatch(p[1]) && Regex.IsMatch(p[2], "^\\d{1,2}$"))
        {
            string file = Path.Combine(Dir("photos"), p[1] + "-" + int.Parse(p[2]) + ".jpg");
            if (r.Method == "GET")
            {
                if (File.Exists(file)) Send(s, 200, "image/jpeg", File.ReadAllBytes(file));
                else Send(s, 404, "application/json", J("{\"error\":\"not found\"}"));
                return;
            }
            if (r.Method == "PUT")
            {
                if (r.Body.Length < 4 || r.Body[0] != 0xFF || r.Body[1] != 0xD8) { Send(s, 400, "application/json", J("{\"error\":\"not a jpeg\"}")); return; }
                lock (WriteLock) WriteAtomic(file, r.Body);
                Send(s, 200, "application/json", J("{\"ok\":true}"));
                return;
            }
        }

        // Attached files (plans, quotes, PDFs…), saved under data\files as <id>-<n>__<original name>.
        if (what == "file" && p.Length == 3 && IdRx.IsMatch(p[1]) && Regex.IsMatch(p[2], "^\\d{1,3}$"))
        {
            string prefix = p[1] + "-" + int.Parse(p[2]) + "__";
            string[] found = Directory.GetFiles(Dir("files"), prefix + "*");
            if (r.Method == "GET")
            {
                if (found.Length > 0) Send(s, 200, "application/octet-stream", File.ReadAllBytes(found[0]));
                else Send(s, 404, "application/json", J("{\"error\":\"not found\"}"));
                return;
            }
            if (r.Method == "PUT")
            {
                string name = "file";
                foreach (string kv in r.Query.Split('&'))
                    if (kv.StartsWith("name=")) name = Uri.UnescapeDataString(kv.Substring(5).Replace('+', ' '));
                name = Regex.Replace(name, "[^A-Za-z0-9 ._()-]", "_").Trim(' ', '.');
                if (name.Length == 0) name = "file";
                if (name.Length > 100) name = name.Substring(name.Length - 100);
                lock (WriteLock)
                {
                    foreach (string f in found) File.Delete(f);
                    WriteAtomic(Path.Combine(Dir("files"), prefix + name), r.Body ?? new byte[0]);
                }
                Send(s, 200, "application/json", J("{\"ok\":true}"));
                return;
            }
        }

        Send(s, 404, "application/json", J("{\"error\":\"not found\"}"));
    }
}
