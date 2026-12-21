using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

[assembly: AssemblyVersion("1.3.0.0")]

namespace TodayCredits
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }

    internal sealed class MainForm : Form
    {
        private static readonly string[] ResourceNames = { "tc_today_js", "tc_token_js", "tc_sqlite_js" };
        private static readonly string[] ScriptNames = { "today-credits.js", "get-codebuddy-token.js", "sqlite-reader.js" };

        private readonly Button _refresh;
        private readonly Button _copy;
        private readonly Label _ideRequests;
        private readonly Label _ideCredits;
        private readonly Label _vscodeRequests;
        private readonly Label _vscodeCredits;
        private readonly Label _status;
        private string _copyText = "";
        private bool _busy;
        private bool _pendingQuery;

        public MainForm()
        {
            Text = "CodeBuddy 今日用量";
            Icon = SystemIcons.Application;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(430, 316);
            BackColor = Color.White;
            Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Regular, GraphicsUnit.Point);

            var title = new Label
            {
                Text = "今日用量",
                Location = new Point(24, 18),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(30, 41, 59)
            };
            var subtitle = new Label
            {
                Text = "按客户端拆分：WorkBuddy Code IDE 端 / VSCode 端",
                Location = new Point(24, 50),
                AutoSize = true,
                ForeColor = Color.FromArgb(120, 130, 145)
            };

            _refresh = new Button { Text = "刷新(&R)", Location = new Point(214, 76), Size = new Size(90, 27) };
            _copy = new Button { Text = "复制(&C)", Location = new Point(310, 76), Size = new Size(90, 27) };

            var ideCard = new Panel
            {
                Location = new Point(24, 116),
                Size = new Size(186, 152),
                BackColor = Color.FromArgb(243, 247, 253)
            };
            ideCard.Controls.Add(new Label
            {
                Text = "WorkBuddy Code IDE 端",
                Location = new Point(14, 12),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(30, 41, 59)
            });
            ideCard.Controls.Add(new Label
            {
                Text = "对话（次）",
                Location = new Point(14, 42),
                AutoSize = true,
                ForeColor = Color.FromArgb(100, 116, 139)
            });
            _ideRequests = new Label
            {
                Text = "—",
                Location = new Point(12, 58),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 20F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(37, 99, 235)
            };
            ideCard.Controls.Add(_ideRequests);
            ideCard.Controls.Add(new Label
            {
                Text = "消耗（积分）",
                Location = new Point(14, 98),
                AutoSize = true,
                ForeColor = Color.FromArgb(100, 116, 139)
            });
            _ideCredits = new Label
            {
                Text = "—",
                Location = new Point(12, 114),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 16F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(37, 99, 235)
            };
            ideCard.Controls.Add(_ideCredits);

            var vscodeCard = new Panel
            {
                Location = new Point(218, 116),
                Size = new Size(186, 152),
                BackColor = Color.FromArgb(255, 247, 237)
            };
            vscodeCard.Controls.Add(new Label
            {
                Text = "VSCode 端",
                Location = new Point(14, 12),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(30, 41, 59)
            });
            vscodeCard.Controls.Add(new Label
            {
                Text = "对话（次）",
                Location = new Point(14, 42),
                AutoSize = true,
                ForeColor = Color.FromArgb(100, 116, 139)
            });
            _vscodeRequests = new Label
            {
                Text = "—",
                Location = new Point(12, 58),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 20F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(217, 119, 6)
            };
            vscodeCard.Controls.Add(_vscodeRequests);
            vscodeCard.Controls.Add(new Label
            {
                Text = "消耗（积分）",
                Location = new Point(14, 98),
                AutoSize = true,
                ForeColor = Color.FromArgb(100, 116, 139)
            });
            _vscodeCredits = new Label
            {
                Text = "—",
                Location = new Point(12, 114),
                AutoSize = true,
                Font = new Font("Microsoft YaHei UI", 16F, FontStyle.Bold, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(217, 119, 6)
            };
            vscodeCard.Controls.Add(_vscodeCredits);

            _status = new Label
            {
                Text = "准备就绪",
                Location = new Point(24, 280),
                Size = new Size(382, 20),
                AutoEllipsis = true,
                ForeColor = Color.FromArgb(120, 130, 145)
            };
            var note = new Label
            {
                Text = "数据延迟 2-3 小时。需已登录 CodeBuddy、Node.js 14+。",
                Location = new Point(24, 300),
                Size = new Size(382, 20),
                Font = new Font("Microsoft YaHei UI", 8F, FontStyle.Regular, GraphicsUnit.Point),
                ForeColor = Color.FromArgb(150, 158, 170)
            };

            Controls.AddRange(new Control[] { title, subtitle, _refresh, _copy, ideCard, vscodeCard, _status, note });

            _refresh.Click += delegate { Query(); };
            _copy.Click += delegate { CopyResult(); };
            Shown += delegate { Query(); };
        }

        private void Query()
        {
            if (_busy) { _pendingQuery = true; return; }
            _busy = true;
            _refresh.Enabled = false;
            _copyText = "";

            _ideRequests.Text = "…";
            _ideCredits.Text = "…";
            _vscodeRequests.Text = "…";
            _vscodeCredits.Text = "…";
            SetStatus("正在查询今日…", Color.FromArgb(120, 130, 145));

            var worker = new BackgroundWorker();
            worker.DoWork += delegate(object s, DoWorkEventArgs e)
            {
                e.Result = RunQuery();
            };
            worker.RunWorkerCompleted += delegate(object s, RunWorkerCompletedEventArgs e)
            {
                _busy = false;
                _refresh.Enabled = true;
                try
                {
                    if (e.Error != null)
                    {
                        ClearValues();
                        SetStatus("查询失败：" + e.Error.Message, Color.FromArgb(200, 60, 50));
                        return;
                    }

                    string json = (string)e.Result;
                    string day = Section(json, "day");
                    if (day.Length == 0)
                    {
                        ClearValues();
                        SetStatus("返回数据缺少今日信息，请重新编译 exe", Color.FromArgb(200, 60, 50));
                        return;
                    }

                    string ideReq = Value(Field(day, "ideRequests"));
                    string ideCre = Credits(Field(day, "ideCredits"));
                    string vsReq = Value(Field(day, "vscodeRequests"));
                    string vsCre = Credits(Field(day, "vscodeCredits"));
                    string date = Value(Field(day, "date"));
                    _ideRequests.Text = ideReq;
                    _ideCredits.Text = ideCre;
                    _vscodeRequests.Text = vsReq;
                    _vscodeCredits.Text = vsCre;

                    _copyText =
                        string.Format("今日 {0}", date) + Environment.NewLine
                      + string.Format("WorkBuddy Code IDE 端：请求对话 {0} 次，消耗 {1} 积分", ideReq, ideCre) + Environment.NewLine
                      + string.Format("VSCode 端：请求对话 {0} 次，消耗 {1} 积分", vsReq, vsCre);

                    string warnings = Field(json, "warnings");
                    SetStatus(
                        "更新于 " + DateTime.Now.ToString("HH:mm:ss")
                        + (warnings.Length > 0 ? "  ·  警告: " + warnings : ""),
                        warnings.Length > 0 ? Color.FromArgb(200, 120, 20) : Color.FromArgb(120, 130, 145));
                }
                finally
                {
                    if (_pendingQuery)
                    {
                        _pendingQuery = false;
                        Query();
                    }
                }
            };
            worker.RunWorkerAsync();
        }

        private void ClearValues()
        {
            _ideRequests.Text = "—";
            _ideCredits.Text = "—";
            _vscodeRequests.Text = "—";
            _vscodeCredits.Text = "—";
        }

        private void CopyResult()
        {
            if (_copyText.Length == 0)
            {
                SetStatus("暂无可复制的数据", Color.FromArgb(200, 120, 20));
                return;
            }
            Clipboard.SetText(_copyText);
            SetStatus("已复制今日摘要", Color.FromArgb(120, 130, 145));
        }

        private void SetStatus(string text, Color color)
        {
            _status.Text = text;
            _status.ForeColor = color;
        }

        private static string Value(string v)
        {
            return string.IsNullOrEmpty(v) ? "?" : v;
        }

        private static string Credits(string v)
        {
            decimal c;
            if (decimal.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out c))
                return c.ToString("0.00", CultureInfo.InvariantCulture);
            return Value(v);
        }

        // 范围对象内部只有标量字段，按花括号配对取出顶层的一段即可
        private static string Section(string json, string key)
        {
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\\{([^{}]*)\\}");
            return m.Success ? m.Groups[1].Value : "";
        }

        private static string Field(string json, string key)
        {
            Match m = Regex.Match(json,
                "\"" + Regex.Escape(key) + "\"\\s*:\\s*(\"(?:[^\"\\\\]|\\\\.)*\"|-?[0-9]+(?:\\.[0-9]+)?|true|false|null)");
            if (!m.Success) return "";
            string v = m.Groups[1].Value;
            if (v.Length >= 2 && v[0] == '"') return v.Substring(1, v.Length - 2);
            return v;
        }

        private static string EnsureScripts()
        {
            string dir = Path.Combine(Path.GetTempPath(),
                "today-credits-" + typeof(MainForm).Assembly.GetName().Version);
            Directory.CreateDirectory(dir);
            Assembly asm = typeof(MainForm).Assembly;
            for (int i = 0; i < ResourceNames.Length; i++)
            {
                using (Stream src = asm.GetManifestResourceStream(ResourceNames[i]))
                {
                    if (src == null) throw new Exception("缺少内嵌脚本 " + ScriptNames[i] + "，请重新编译");
                    using (FileStream dst = File.Create(Path.Combine(dir, ScriptNames[i])))
                    {
                        src.CopyTo(dst);
                    }
                }
            }
            return dir;
        }

        private static string RunQuery()
        {
            string script = Path.Combine(EnsureScripts(), "today-credits.js");
            var psi = new ProcessStartInfo
            {
                FileName = "node",
                Arguments = "\"" + script + "\" --json --summary --ranges=day",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            var stdout = new StringBuilder();
            var stderr = new StringBuilder();
            try
            {
                Process proc = Process.Start(psi);
                if (proc == null) throw new Exception("无法启动 Node 进程");
                using (proc)
                {
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data != null) stdout.AppendLine(e.Data);
                    };
                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data != null) stderr.AppendLine(e.Data);
                    };
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    proc.WaitForExit();
                    if (proc.ExitCode != 0)
                    {
                        string msg = stderr.ToString().Trim();
                        throw new Exception(msg.Length > 0 ? msg : "Node 退出码 " + proc.ExitCode);
                    }
                }
            }
            catch (Win32Exception)
            {
                throw new Exception("未找到 Node.js，请安装 Node.js 14+ 并加入 PATH");
            }
            string result = stdout.ToString().Trim();
            if (result.Length == 0) throw new Exception("未获得查询结果");
            return result;
        }
    }
}
