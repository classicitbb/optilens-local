using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class OptiLensHostMonitor : Form
{
    private static readonly string monitorLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "logs", "host-monitor.log");
    private Button dnsConsoleButton;
    private Button renewCertificateButton;
    private static readonly Color Canvas = Color.FromArgb(244, 242, 237);
    private static readonly Color Ink = Color.FromArgb(11, 30, 53);
    private static readonly Color Accent = Color.FromArgb(18, 108, 123);
    private static readonly Color Border = Color.FromArgb(205, 213, 223);

    private readonly string projectRoot;
    private readonly int port;
    private readonly HttpClient http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly NotifyIcon tray;
    private readonly Label summary = new Label();
    private readonly Label updateStatus = new Label();
    private readonly Button checkUpdatesButton = new Button { Text = "Check for updates", Width = 125 };
    private readonly Button applyUpdatesButton = new Button { Text = "Apply pushed updates", Width = 145, Enabled = false };
    private readonly Button fixErrorsButton = new Button { Text = "Super-user Fix errors", Width = 150, Enabled = false };
    private readonly Button startServiceButton = new Button { Text = "Start service", Width = 100 };
    private readonly Button restartServiceButton = new Button { Text = "Restart service", Width = 110 };
    private readonly Button stopServiceButton = new Button { Text = "Shut down service", Width = 120 };
    private readonly ListView connections = new ListView();
    private readonly Label sourceStatus = new Label();
    private readonly Label sourceParity = new Label();
    private readonly Label sourceMessage = new Label();
    private readonly Button rxAliasSyncButton = new Button { Text = "Sync RX aliases now", Width = 135 };
    private readonly Label rxAliasSyncMessage = new Label();
    private readonly Label httpsStatus = new Label();
    private readonly Label localCaStatus = new Label();
    private readonly Label syncStatus = new Label();
    private readonly Label syncCredentials = new Label();
    private readonly TextBox resultBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill };
    private readonly TextBox logsBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill };
    private readonly TextBox accountBox = new TextBox { Width = 150 };
    private readonly Dictionary<string, CheckBox> entityChecks = new Dictionary<string, CheckBox>();
    private readonly CheckBox suppressEmails = new CheckBox { Text = "Suppress statement emails (backfill)", AutoSize = true };
    private readonly Timer timer = new Timer { Interval = 10000 };
    private readonly Timer activationTimer = new Timer { Interval = 250 };
    private readonly System.Threading.EventWaitHandle showSignal;
    private readonly Button syncNowButton = new Button { Text = "Sync now" };
    private bool serviceOnline;
    private bool serviceActionInProgress;
    private bool refreshInProgress;
    private bool activityRefreshInProgress;
    private bool exitRequested;
    private bool firstRefresh = true;
    private string lastIncidentFingerprint = "";
    private bool repairInProgress;
    private readonly bool startVisible;
    private bool updateInProgress;
    private Form updateProgressWindow;
    private TextBox updateProgressBox;
    private Label updateProgressSummary;
    private ProgressBar updateProgressBar;
    private string updatePendingNotes = "";
    private bool updateNeedsRestart = true;
    private bool restartInProgress;
    private DateTime restartProgressStartedAt;
    private string restartProgressRunId = "";
    private Form restartProgressWindow;
    private ProgressBar restartProgressBar;
    private TextBox restartProgressBox;
    private Label restartProgressSummary;
    private readonly Timer restartProgressTimer = new Timer { Interval = 1000 };
    private ToolStripMenuItem trayStartService;
    private ToolStripMenuItem trayRestartService;
    private ToolStripMenuItem trayStopService;

    public OptiLensHostMonitor(string root, int requestedPort, System.Threading.EventWaitHandle signal, bool visibleOnStartup)
    {
        projectRoot = root;
        port = requestedPort;
        showSignal = signal;
        startVisible = visibleOnStartup;
        Text = "OptiLens Local Host Monitor";
        ClientSize = new Size(940, 620);
        MinimumSize = new Size(690, 460);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Segoe UI", 9);
        StartPosition = FormStartPosition.CenterScreen;
        ShowInTaskbar = true;
        Icon = Icon.ExtractAssociatedIcon(Process.GetCurrentProcess().MainModule.FileName) ?? SystemIcons.Application;

        summary.Text = "Checking local service…";
        summary.AutoEllipsis = true;
        summary.SetBounds(20, 53, 900, 23);
        summary.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        Controls.Add(summary);

        var heading = new Label { Text = "OptiLens Local Host Monitor", AutoSize = true, Font = new Font("Segoe UI", 17, FontStyle.Bold), Location = new Point(18, 15) };
        Controls.Add(heading);

        var tabs = new TabControl { Location = new Point(18, 86), Size = new Size(904, 516), Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right };
        Controls.Add(tabs);
        tabs.TabPages.Add(BuildConnectionsPage());
        var activityPage = BuildHostActivityPage();
        var syncPage = BuildSyncPage();
        tabs.TabPages.Add(activityPage);
        tabs.TabPages.Add(syncPage);
        tabs.TabPages.Add(BuildHttpsPage());
        ApplyMonitorAppearance(this);

        var menu = new ContextMenuStrip { Font = Font };
        menu.Items.Add("Open monitor", null, delegate { ShowMonitorWindow(); });
        menu.Items.Add("Open OptiLens Local", null, delegate { Process.Start(new ProcessStartInfo("http://127.0.0.1:" + port + "/") { UseShellExecute = true }); });
        menu.Items.Add("Open OptiLens HTTPS", null, delegate { Process.Start(new ProcessStartInfo("https://optilens.cv.net/") { UseShellExecute = true }); });
        menu.Items.Add("Open local DNS console", null, delegate { Process.Start(new ProcessStartInfo("http://127.0.0.1:5380/") { UseShellExecute = true }); });
        trayStartService = new ToolStripMenuItem("Start OptiLens Local");
        trayStartService.Click += async delegate { await SetServiceRunning(true); };
        menu.Items.Add(trayStartService);
        trayRestartService = new ToolStripMenuItem("Restart OptiLens Local");
        trayRestartService.Click += delegate { BeginRestartProgressWorkflow(true, "Restart requested from the tray."); };
        menu.Items.Add(trayRestartService);
        trayStopService = new ToolStripMenuItem("Shut down OptiLens Local");
        trayStopService.Click += async delegate { await SetServiceRunning(false); };
        menu.Items.Add(trayStopService);
        menu.Items.Add("Check for pushed updates", null, async delegate { await CheckUpdates(); });
        menu.Items.Add("Exit monitor", null, delegate { exitRequested = true; Close(); });
        tray = new NotifyIcon { Icon = Icon, Text = "OptiLens Local Host Monitor", ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += delegate { ShowMonitorWindow(); };

        timer.Tick += async delegate {
            await RefreshAll();
            if (Visible && tabs.SelectedTab == syncPage) await RefreshLogs();
        };
        tabs.SelectedIndexChanged += async delegate {
            if (tabs.SelectedTab == activityPage) await RefreshHostActivity();
            if (tabs.SelectedTab == syncPage) await RefreshLogs();
        };
        activationTimer.Tick += delegate { try { if (showSignal.WaitOne(0)) ShowMonitorWindow(); } catch { } };
        restartProgressTimer.Tick += async delegate { await RefreshRestartProgress(); };
        Shown += async delegate { await RefreshAll(); await CheckUpdates(); };
        FormClosing += OnFormClosing;
        FormClosed += delegate { Log("closed"); timer.Stop(); restartProgressTimer.Stop(); tray.Visible = false; tray.Dispose(); http.Dispose(); };
        timer.Start();
        activationTimer.Start();
        Log("started port " + port);
    }

    private TabPage BuildConnectionsPage()
    {
        var page = new TabPage("Connections");
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 3, ColumnCount = 1 };
        layout.Padding = new Padding(10);
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 106));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 55));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 45));
        page.Controls.Add(layout);

        var service = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoScroll = true, WrapContents = true };
        updateStatus.Text = "Updates: not checked"; updateStatus.AutoSize = true; service.Controls.Add(updateStatus);
        service.SetFlowBreak(updateStatus, true);
        service.Controls.Add(checkUpdatesButton); service.Controls.Add(applyUpdatesButton); service.Controls.Add(fixErrorsButton);
        service.Controls.Add(startServiceButton); service.Controls.Add(restartServiceButton); service.Controls.Add(stopServiceButton);
        layout.Controls.Add(service, 0, 0);
        connections.View = View.Details;
        connections.FullRowSelect = true;
        connections.AccessibleName = "Service connections";
        connections.Dock = DockStyle.Fill;
        connections.Columns.Add("Connection", 230);
        connections.Columns.Add("Status", 100);
        connections.Columns.Add("Detail", 340);
        layout.Controls.Add(connections, 0, 1);

        var source = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(8), AutoScroll = true, WrapContents = true };
        layout.Controls.Add(source, 0, 2);
        source.Controls.Add(new Label { Text = "Innovations source backend", AutoSize = true, Font = new Font("Segoe UI", 9, FontStyle.Bold) });
        sourceStatus.Text = "Active: checking…"; sourceStatus.AutoSize = true; source.Controls.Add(sourceStatus);
        sourceParity.AutoSize = true; source.Controls.Add(sourceParity);
        source.Controls.Add(rxAliasSyncButton);
        rxAliasSyncMessage.AutoSize = true; source.Controls.Add(rxAliasSyncMessage);
        sourceMessage.AutoSize = true; source.Controls.Add(sourceMessage);
        rxAliasSyncButton.Click += async delegate { await StartRxAliasSync(); };
        checkUpdatesButton.Click += async delegate { await CheckUpdates(); };
        applyUpdatesButton.Click += async delegate { await ApplyUpdates(); };
        fixErrorsButton.Click += async delegate { await FixErrors(); };
        startServiceButton.Click += async delegate { await SetServiceRunning(true); };
        restartServiceButton.Click += delegate { BeginRestartProgressWorkflow(true, "Restart requested from Connections."); };
        stopServiceButton.Click += async delegate { await SetServiceRunning(false); };
        return page;
    }

    private TabPage BuildSyncPage()
    {
        var page = new TabPage("Innovations Sync");
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 3, ColumnCount = 1 };
        layout.Padding = new Padding(10);
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 104));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 62));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        page.Controls.Add(layout);

        var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(8), AutoScroll = true, WrapContents = true };
        layout.Controls.Add(actions, 0, 0);
        syncStatus.Text = "Sync: checking…"; syncStatus.AutoSize = true; actions.Controls.Add(syncStatus);
        syncCredentials.Text = "Credentials: checking…"; syncCredentials.AutoSize = true; actions.Controls.Add(syncCredentials);
        actions.SetFlowBreak(syncCredentials, true);
        actions.Controls.Add(new Label { Text = "Account", AutoSize = true, Margin = new Padding(4, 8, 4, 0) });
        accountBox.AccessibleName = "Account";
        actions.Controls.Add(accountBox);
        var selfTest = new Button { Text = "Run self-test" }; selfTest.Click += async delegate { await RunSelfTest(); }; actions.Controls.Add(selfTest);
        var dryRun = new Button { Text = "Dry run" }; dryRun.Click += async delegate { await RunSync(false); }; actions.Controls.Add(dryRun);
        syncNowButton.Click += async delegate { await RunSync(true); }; actions.Controls.Add(syncNowButton);
        var refresh = new Button { Text = "Refresh logs" }; refresh.Click += async delegate { await RefreshLogs(); }; actions.Controls.Add(refresh);

        var entities = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(8), AutoScroll = true, WrapContents = true };
        layout.Controls.Add(entities, 0, 1);
        foreach (var name in new[] { "customers", "contacts", "balances", "order_activity", "statements", "statement_lines" })
        {
            var check = new CheckBox { Text = name.Replace("_", " "), Tag = name, AutoSize = true, Checked = name == "customers" || name == "contacts" };
            entityChecks[name] = check; entities.Controls.Add(check);
        }
        entities.Controls.Add(suppressEmails);

        var split = new SplitContainer { Dock = DockStyle.Fill, Orientation = Orientation.Horizontal, SplitterDistance = 105 };
        resultBox.AccessibleName = "Sync results";
        logsBox.AccessibleName = "Sync logs";
        resultBox.Text = "Self-test and sync results will appear here.";
        logsBox.Text = "Loading sync logs…";
        split.Panel1.Controls.Add(resultBox); split.Panel2.Controls.Add(logsBox);
        layout.Controls.Add(split, 0, 2);
        return page;
    }

    private TabPage BuildHostActivityPage()
    {
        var page = new TabPage("Tasks & Processes");
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 3, ColumnCount = 1 };
        layout.Padding = new Padding(10);
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 58));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 42));
        page.Controls.Add(layout);
        var header = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(6), WrapContents = false };
        header.Controls.Add(new Label { Text = "Scheduled tasks and host processes (read only)", AutoSize = true, Margin = new Padding(3, 8, 12, 0) });
        var refresh = new Button { Text = "Refresh", AutoSize = true };
        refresh.Click += async delegate { await RefreshHostActivity(); };
        header.Controls.Add(refresh);
        layout.Controls.Add(header, 0, 0);
        ConfigureActivityList(activityTasks, new[] { new KeyValuePair<string, int>("Scheduled task", 250), new KeyValuePair<string, int>("State", 95), new KeyValuePair<string, int>("Last run", 145), new KeyValuePair<string, int>("Last result", 90), new KeyValuePair<string, int>("Next run", 145) });
        ConfigureActivityList(activityProcesses, new[] { new KeyValuePair<string, int>("Process", 220), new KeyValuePair<string, int>("PID", 75), new KeyValuePair<string, int>("Started", 180), new KeyValuePair<string, int>("Memory", 100) });
        activityTasks.AccessibleName = "Scheduled tasks";
        activityProcesses.AccessibleName = "Host processes";
        layout.Controls.Add(activityTasks, 0, 1);
        layout.Controls.Add(activityProcesses, 0, 2);
        return page;
    }

    private readonly ListView activityTasks = new ListView();
    private readonly ListView activityProcesses = new ListView();

    private static void ConfigureActivityList(ListView list, IEnumerable<KeyValuePair<string, int>> columns)
    {
        list.View = View.Details; list.FullRowSelect = true; list.ShowItemToolTips = true; list.Dock = DockStyle.Fill;
        foreach (var column in columns) list.Columns.Add(column.Key, column.Value);
    }

    private async Task RefreshHostActivity()
    {
        if (activityRefreshInProgress) return;
        activityRefreshInProgress = true;
        try
        {
            var output = await RunCapturedHostScript("get-monitor-host-activity.ps1", "", 15000);
            var data = Map(json.DeserializeObject(output));
            activityTasks.BeginUpdate(); activityTasks.Items.Clear();
            foreach (var item in json.DeserializeObject(json.Serialize(Value(data, "tasks"))) as object[] ?? new object[0])
            { var rowData = Map(item); var row = new ListViewItem(S(Value(rowData, "name"))); row.SubItems.Add(S(Value(rowData, "state"))); row.SubItems.Add(S(Value(rowData, "lastRun"))); row.SubItems.Add(S(Value(rowData, "lastResult"))); row.SubItems.Add(S(Value(rowData, "nextRun"))); activityTasks.Items.Add(row); }
            activityTasks.EndUpdate();
            activityProcesses.BeginUpdate(); activityProcesses.Items.Clear();
            foreach (var item in json.DeserializeObject(json.Serialize(Value(data, "processes"))) as object[] ?? new object[0])
            { var rowData = Map(item); var row = new ListViewItem(S(Value(rowData, "name"))); row.SubItems.Add(S(Value(rowData, "pid"))); row.SubItems.Add(S(Value(rowData, "started"))); row.SubItems.Add(S(Value(rowData, "memory"))); activityProcesses.Items.Add(row); }
            activityProcesses.EndUpdate();
        }
        catch (Exception ex)
        {
            activityTasks.Items.Clear();
            activityProcesses.Items.Clear();
            var failure = new ListViewItem("Inventory unavailable") { ToolTipText = ex.Message };
            failure.SubItems.Add("Error");
            failure.SubItems.Add(ex.Message);
            activityTasks.Items.Add(failure);
        }
        finally { activityRefreshInProgress = false; }
    }

    private TabPage BuildHttpsPage()
    {
        var page = new TabPage("HTTPS & DNS");
        var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(12), AutoScroll = true, WrapContents = true };
        page.Controls.Add(layout);
        layout.Controls.Add(new Label { Text = "OptiLens LAN HTTPS", AutoSize = true, Font = new Font("Segoe UI", 10, FontStyle.Bold) });
        httpsStatus.AutoSize = true; localCaStatus.AutoSize = true;
        layout.SetFlowBreak(layout.Controls[0], true);
        layout.Controls.Add(httpsStatus);
        layout.SetFlowBreak(httpsStatus, true);
        layout.Controls.Add(localCaStatus);
        layout.SetFlowBreak(localCaStatus, true);
        var openHttps = new Button { Text = "Open HTTPS site", Width = 120 };
        var openDns = new Button { Text = "Open DNS console", Width = 120 };
        var exportRoot = new Button { Text = "Open root certificate", Width = 145 };
        var renewLeaf = new Button { Text = "Renew server certificate", Width = 165 };
        dnsConsoleButton = openDns;
        renewCertificateButton = renewLeaf;
        openDns.Enabled = renewLeaf.Enabled = false;
        layout.Controls.Add(openHttps); layout.Controls.Add(openDns); layout.Controls.Add(exportRoot); layout.Controls.Add(renewLeaf);
        layout.SetFlowBreak(renewLeaf, true);
        layout.Controls.Add(new Label { Text = "On split-host installations, manage DNS and certificate renewal on the DNS and signing host.", AutoSize = true, MaximumSize = new Size(650, 0) });
        openHttps.Click += delegate { Process.Start(new ProcessStartInfo("https://optilens.cv.net/") { UseShellExecute = true }); };
        openDns.Click += delegate { Process.Start(new ProcessStartInfo("http://127.0.0.1:5380/") { UseShellExecute = true }); };
        exportRoot.Click += delegate { Process.Start(new ProcessStartInfo(Path.Combine(projectRoot, "data", "certificates")) { UseShellExecute = true }); };
        renewLeaf.Click += delegate { if (MessageBox.Show("Issue and bind a fresh OptiLens server certificate now?", "Confirm certificate renewal", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes) RunHostScript("manage-local-https.ps1", false, "-Action RenewServerCertificate"); };
        return page;
    }

    private void ApplyMonitorAppearance(Control control)
    {
        if (SystemInformation.HighContrast) return;

        if (control is Form)
        {
            control.BackColor = Canvas;
            control.ForeColor = Ink;
        }
        else if (control is TabPage)
        {
            ((TabPage)control).UseVisualStyleBackColor = false;
            control.BackColor = Color.White;
        }
        else if (control is Button)
        {
            var button = (Button)control;
            bool primary = button == applyUpdatesButton || button == startServiceButton
                || button == restartServiceButton || button == syncNowButton;
            button.AutoSize = true;
            button.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            button.MinimumSize = new Size(button.Width, 34);
            button.Margin = new Padding(3, 3, 5, 4);
            button.Padding = new Padding(8, 0, 8, 0);
            button.UseVisualStyleBackColor = false;
            button.FlatStyle = FlatStyle.Flat;
            EventHandler updateColors = delegate {
                bool emphasized = button.Enabled && primary;
                button.BackColor = !button.Enabled ? Color.FromArgb(239, 242, 245) : emphasized ? Accent : Color.White;
                button.ForeColor = !button.Enabled ? Color.FromArgb(90, 106, 119) : emphasized ? Color.White : Ink;
                button.FlatAppearance.BorderColor = emphasized ? Accent : Border;
                button.FlatAppearance.MouseOverBackColor = emphasized ? Color.FromArgb(15, 85, 98) : Canvas;
            };
            button.EnabledChanged += updateColors;
            updateColors(button, EventArgs.Empty);
        }
        else if (control is ListView || control is TextBox)
        {
            control.BackColor = Color.White;
            control.ForeColor = Ink;
        }

        foreach (Control child in control.Controls) ApplyMonitorAppearance(child);
    }

    private async Task<string> Api(string path, string method = "GET", object body = null)
    {
        var request = new HttpRequestMessage(new HttpMethod(method), "http://127.0.0.1:" + port + path);
        if (body != null) request.Content = new StringContent(json.Serialize(body), Encoding.UTF8, "application/json");
        var response = await http.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode) throw new InvalidOperationException(text);
        return text;
    }

    private static object Value(IDictionary<string, object> map, string key) { object value; return map != null && map.TryGetValue(key, out value) ? value : null; }
    private static string S(object value) { return value == null ? "" : Convert.ToString(value); }
    private static IDictionary<string, object> Map(object value) { return value as IDictionary<string, object>; }

    private async Task RefreshAll()
    {
        if (refreshInProgress || serviceActionInProgress) return;
        refreshInProgress = true;
        serviceOnline = false;
        try
        {
            var live = Map(json.DeserializeObject(await Api("/api/health/live")));
            serviceOnline = S(Value(live, "service")) == "optilens-local";
            if (!serviceOnline) throw new InvalidOperationException("OptiLens liveness check failed.");
            SetServiceControls();
            var health = Map(json.DeserializeObject(await Api("/api/health")));
            connections.Items.Clear();
            var hasFailure = false;
            var hasWarning = false;
            var failedConnections = new List<string>();
            foreach (var key in new[] { "appDatabase", "sourceDatabase", "innovationsSync", "rxAliasSync" })
            {
                var item = Map(Value(health, key)); if (item == null) continue;
                var state = S(Value(item, "state"));
                if (state == "error" || state == "offline" || state == "failed") hasFailure = true;
                if (state == "error" || state == "offline" || state == "failed") failedConnections.Add(S(Value(item, "name")));
                else if (state != "online" && state != "enabled" && state != "ready-for-import") hasWarning = true;
                var row = new ListViewItem(S(Value(item, "name"))); row.SubItems.Add(state.ToUpperInvariant()); row.SubItems.Add(S(Value(item, "detail")));
                row.ForeColor = ColorFor(state); connections.Items.Add(row);
            }
            var overall = hasFailure ? "Needs attention" : hasWarning ? "Working with warnings" : "All connections healthy";
            summary.Text = overall + " — hosted service is responding.";
            summary.ForeColor = hasFailure ? Color.Firebrick : hasWarning ? Color.DarkGoldenrod : Color.ForestGreen;
            tray.Icon = hasFailure ? SystemIcons.Error : hasWarning ? SystemIcons.Warning : SystemIcons.Information;
            tray.Text = "OptiLens Local: " + overall;
            fixErrorsButton.Enabled = hasFailure && !repairInProgress && !restartInProgress;
            await RefreshSource();
            await RefreshSyncStatus();
            await RefreshRxAliasSyncStatus();
            await RefreshQboInvoiceSyncStatus();
            await RefreshTlsStatus();
            if (hasFailure) await ReportIncident(failedConnections);
            if (firstRefresh && !startVisible && !hasFailure && !hasWarning)
            {
                firstRefresh = false;
                BeginInvoke(new Action(HideToTray));
            }
            else
            {
                firstRefresh = false;
            }
        }
        catch (Exception error)
        {
            if (serviceOnline)
            {
                summary.Text = "Service is responding; connection checks are unavailable.";
                summary.ForeColor = Color.DarkGoldenrod;
                Log("health refresh failed: " + error.Message);
                return;
            }
            if (File.Exists(Path.Combine(projectRoot, "data", "service-stop.requested")))
            {
                summary.Text = "OptiLens Local was shut down by an operator.";
                summary.ForeColor = Color.DarkGoldenrod;
                tray.Icon = SystemIcons.Information;
                tray.Text = "OptiLens Local: shut down";
                SetServiceControls();
                fixErrorsButton.Enabled = false;
                return;
            }
            summary.Text = "OptiLens Local service is offline — use Start service to restore it.";
            summary.ForeColor = Color.Firebrick;
            tray.Icon = SystemIcons.Error; tray.Text = "OptiLens Local: service offline";
            SetServiceControls();
            fixErrorsButton.Enabled = !restartInProgress;
            var _ = ReportIncident(new List<string> { "OptiLens Local service" });
            if (!restartInProgress && !serviceActionInProgress) RunHostScript("ensure-app-running.ps1");
        }
        finally { refreshInProgress = false; }
    }

    private async Task CheckUpdates()
    {
        try
        {
            var status = Map(json.DeserializeObject(await Api("/api/monitor/updates")));
            var available = Convert.ToBoolean(Value(status, "available"));
            var applying = Convert.ToBoolean(Value(status, "applying"));
            var git = Map(Value(status, "git"));
            var plan = Map(Value(status, "plan"));
            var localChanges = git != null && Convert.ToBoolean(Value(git, "localChanges"));
            var run = Map(Value(status, "updateRun"));
            var areas = Value(status, "changedAreas") as object[];

            updatePendingNotes = DescribePending(git);
            updateNeedsRestart = Value(plan, "restartService") == null || Convert.ToBoolean(Value(plan, "restartService"));
            if (applying)
            {
                updateStatus.Text = "Update in progress: " + (run == null ? "starting" : S(Value(run, "phase")) + " (" + S(Value(run, "percent")) + "%)");
                updateStatus.ForeColor = Color.DarkGoldenrod;
            }
            else if (available && localChanges)
            {
                updateStatus.Text = "Updates ready, but blocked by local changes: " + JoinList(Value(git, "dirtyFiles"), 3);
                updateStatus.ForeColor = Color.Firebrick;
            }
            else if (available)
            {
                var behind = git == null ? 0 : Convert.ToInt32(Value(git, "behind") ?? 0);
                updateStatus.Text = "Updates ready: " + (behind > 0 ? behind + " new commit(s) on " + S(Value(git, "branch")) : (areas == null ? "pushed changes" : areas.Length + " area(s)"));
                updateStatus.ForeColor = Color.DarkGoldenrod;
            }
            else if (git != null && !string.IsNullOrEmpty(S(Value(git, "error"))))
            {
                updateStatus.Text = "Update check: " + S(Value(git, "error"));
                updateStatus.ForeColor = Color.Firebrick;
            }
            else
            {
                var testing = git != null && Convert.ToBoolean(Value(git, "holdsUnmergedWork"));
                updateStatus.Text = testing ? "Up to date. Host is running " + S(Value(git, "currentBranch")) + " (not " + S(Value(git, "branch")) + ")" : "Updates: up to date";
                updateStatus.ForeColor = Color.ForestGreen;
            }
            applyUpdatesButton.Enabled = !updateInProgress && !applying && available && !localChanges;
        }
        catch (Exception error) { updateStatus.Text = "Update check failed: " + error.Message; updateStatus.ForeColor = Color.Firebrick; applyUpdatesButton.Enabled = false; }
    }

    private static string JoinList(object value, int max)
    {
        var items = value as object[];
        if (items == null || items.Length == 0) return "";
        return string.Join(", ", items.Take(max).Select(S)) + (items.Length > max ? " ..." : "");
    }

    // What the operator is about to apply, in words: the commits, and what happens to the branch.
    private string DescribePending(IDictionary<string, object> git)
    {
        if (git == null) return "";
        var text = new StringBuilder();
        var commits = Value(git, "pendingCommits") as object[];
        if (commits != null && commits.Length > 0)
        {
            text.AppendLine("New on " + S(Value(git, "branch")) + ":");
            foreach (var commit in commits.Take(8)) text.AppendLine("  " + S(commit));
        }
        if (Convert.ToBoolean(Value(git, "switchRequired")))
        {
            text.AppendLine();
            text.AppendLine("This host is on branch " + S(Value(git, "currentBranch")) + "; the update switches it to " + S(Value(git, "branch")) + ".");
            if (Convert.ToBoolean(Value(git, "holdsUnmergedWork")))
                text.AppendLine("WARNING: that branch has " + S(Value(git, "ahead")) + " commit(s) not on " + S(Value(git, "branch")) + ". They stay on the branch, but the host stops running them.");
        }
        return text.ToString().TrimEnd();
    }

    private async Task ApplyUpdates()
    {
        var prompt = (updateNeedsRestart ? "Apply after running work finishes, then restart OptiLens Local?" : "Apply the browser update without restarting OptiLens Local?") + (updatePendingNotes.Length > 0 ? Environment.NewLine + Environment.NewLine + updatePendingNotes : "");
        if (MessageBox.Show(prompt, "Confirm update", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        updateInProgress = true;
        applyUpdatesButton.Enabled = false;
        ShowUpdateProgress();
        var requestedAt = DateTime.UtcNow;
        try
        {
            var result = Map(json.DeserializeObject(await Api("/api/monitor/updates/apply", "POST")));
            updateStatus.Text = S(Value(result, "message")); updateStatus.ForeColor = Color.DarkGoldenrod;
            DateTime acceptedAt;
            if (DateTime.TryParse(S(Value(result, "applyingSince")), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out acceptedAt)) requestedAt = acceptedAt;
            if (!Convert.ToBoolean(Value(result, "applying"))) {
                FinishUpdateProgress(true, S(Value(result, "message")));
                return;
            }
            AppendUpdateProgress(updateNeedsRestart ? "Update accepted. OptiLens will wait for running work before restarting." : "Browser update accepted. OptiLens will stay online.");
            // The runner writes its own durable state (data/update-state.json), so the verdict is the
            // runner's, not a guess from whether files still differ. Wait for it; a restart and a
            // dependency install can take minutes.
            var verdict = "";
            for (var attempt = 1; attempt <= 900 && verdict.Length == 0; attempt++)
            {
                await RefreshUpdateProgress();
                await Task.Delay(1000);
                verdict = await RunnerVerdict(requestedAt);
            }
            await RefreshUpdateProgress();
            if (verdict.Length == 0) FinishUpdateProgress(false, "The update runner did not report a result within 15 minutes. Check data/local-update.log.");
        }
        catch (Exception error)
        {
            updateStatus.Text = "Update failed to start: " + error.Message; updateStatus.ForeColor = Color.Firebrick;
            AppendUpdateProgress("UPDATE REQUEST FAILED: " + error.Message);
            FinishUpdateProgress(false, error.Message);
        }
        finally
        {
            updateInProgress = false;
        }
        await RefreshAll();
        await CheckUpdates();
    }

    // "" while the run is still going; otherwise "completed" or "failed" (after showing it).
    private async Task<string> RunnerVerdict(DateTime requestedAt)
    {
        try
        {
            var status = Map(json.DeserializeObject(await Api("/api/monitor/updates?progress=1")));
            var run = Map(Value(status, "updateRun"));
            if (run == null) return "";
            DateTime updated;
            if (!DateTime.TryParse(S(Value(run, "startedAt")), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out updated) || updated < requestedAt) return "";
            var state = S(Value(run, "status"));
            var percent = 0; int.TryParse(S(Value(run, "percent")), out percent);
            if (ProgressUiAlive()) updateProgressBar.Value = Math.Max(0, Math.Min(100, percent));
            if (state == "running")
            {
                if (ProgressUiAlive()) { updateProgressSummary.Text = S(Value(run, "phase")) + " - " + percent + "%"; updateProgressSummary.ForeColor = Color.DarkGoldenrod; }
                return "";
            }
            if (state == "completed") { FinishUpdateProgress(true, S(Value(run, "message"))); return "completed"; }
            if (state == "deferred") { FinishUpdateProgress(false, S(Value(run, "message"))); return "deferred"; }
            if (state == "failed") { FinishUpdateProgress(false, S(Value(run, "error")).Length > 0 ? S(Value(run, "error")) : S(Value(run, "message"))); return "failed"; }
            return "";
        }
        catch { return ""; } // the service is restarting; keep waiting
    }

    private void FinishUpdateProgress(bool ok, string message)
    {
        if (ProgressUiAlive())
        {
            updateProgressSummary.Text = (ok ? "Update completed. " : "Update did not complete. ") + message;
            updateProgressSummary.ForeColor = ok ? Color.ForestGreen : Color.Firebrick;
            if (ok) updateProgressBar.Value = 100;
        }
        updateStatus.Text = ok ? "Updates: up to date" : "Update failed: " + message;
        updateStatus.ForeColor = ok ? Color.ForestGreen : Color.Firebrick;
        AppendUpdateProgress((ok ? "COMPLETED: " : "FAILED: ") + message);
        tray.ShowBalloonTip(5000, "OptiLens Local update", (ok ? "Completed. " : "Failed. ") + message, ok ? ToolTipIcon.Info : ToolTipIcon.Error);
    }

    private void ShowUpdateProgress()
    {
        if (updateProgressWindow == null || updateProgressWindow.IsDisposed)
        {
            updateProgressWindow = new Form { Text = "OptiLens Local Update Progress", ClientSize = new Size(820, 520), StartPosition = FormStartPosition.CenterParent, MinimizeBox = true };
            updateProgressSummary = new Label { Text = "Preparing update runner…", Dock = DockStyle.Top, Height = 34, Padding = new Padding(10, 8, 10, 0), ForeColor = Color.DarkGoldenrod };
            updateProgressBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill, Font = new Font("Consolas", 9) };
            updateProgressBar = new ProgressBar { Dock = DockStyle.Top, Height = 14, Minimum = 0, Maximum = 100, Style = ProgressBarStyle.Continuous };
            updateProgressWindow.Controls.Add(updateProgressBox);
            updateProgressWindow.Controls.Add(updateProgressBar);
            updateProgressWindow.Controls.Add(updateProgressSummary);
            updateProgressWindow.Padding = new Padding(12);
            updateProgressBox.AccessibleName = "update progress log";
            ApplyMonitorAppearance(updateProgressWindow);
        }
        updateProgressWindow.Show();
        updateProgressWindow.BringToFront();
    }

    // The operator can close the progress window mid-run; its controls are then disposed and the
    // run keeps going, so every write to them is guarded and the tray balloon carries the verdict.
    private bool ProgressUiAlive()
    {
        return updateProgressWindow != null && !updateProgressWindow.IsDisposed
            && updateProgressBox != null && !updateProgressBox.IsDisposed
            && updateProgressSummary != null && !updateProgressSummary.IsDisposed
            && updateProgressBar != null && !updateProgressBar.IsDisposed;
    }

    private void AppendUpdateProgress(string text)
    {
        if (!ProgressUiAlive()) return;
        updateProgressBox.AppendText(DateTime.Now.ToString("HH:mm:ss") + " " + text + Environment.NewLine);
        updateProgressBox.SelectionStart = updateProgressBox.TextLength;
        updateProgressBox.ScrollToCaret();
    }

    private async Task RefreshUpdateProgress()
    {
        try
        {
            var response = Map(json.DeserializeObject(await Api("/api/monitor/updates/logs")));
            var logs = Value(response, "logs") as object[];
            var updateLog = logs == null ? null : logs.Select(Map).FirstOrDefault(log => S(Value(log, "path")).EndsWith("data/local-update.log", StringComparison.OrdinalIgnoreCase));
            if (updateLog != null && ProgressUiAlive())
            {
                var text = S(Value(updateLog, "text"));
                if (!string.Equals(updateProgressBox.Tag as string, text, StringComparison.Ordinal))
                {
                    updateProgressBox.Text = text;
                    updateProgressBox.Tag = text;
                    updateProgressBox.SelectionStart = updateProgressBox.TextLength;
                    updateProgressBox.ScrollToCaret();
                }
            }
            if (ProgressUiAlive()) { updateProgressSummary.Text = "Update runner is active. Refreshing diagnostic log every second…"; updateProgressSummary.ForeColor = Color.DarkGoldenrod; }
        }
        catch (Exception error)
        {
            if (ProgressUiAlive()) { updateProgressSummary.Text = "Waiting for service to restart: " + error.Message; updateProgressSummary.ForeColor = Color.DarkGoldenrod; }
        }
    }

    private async Task ReportIncident(List<string> failedConnections)
    {
        var fingerprint = string.Join(",", failedConnections.OrderBy(value => value));
        if (fingerprint == lastIncidentFingerprint) return;
        lastIncidentFingerprint = fingerprint;
        try { await Api("/api/monitor/incidents", "POST", new { fingerprint = "health:" + fingerprint, title = "OptiLens Local connection error", message = "The host monitor detected one or more failed connections.", failedConnections = failedConnections }); } catch { }
    }

    private async Task FixErrors()
    {
        if (repairInProgress) return;
        if (MessageBox.Show("This privileged command collects host evidence and runs one bounded repair. It never edits source files automatically. Continue?", "Super-user Fix errors", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        repairInProgress = true; fixErrorsButton.Enabled = false;
        try
        {
            var failed = connections.Items.Cast<ListViewItem>().Where(item => item.ForeColor == Color.Firebrick).Select(item => item.Text).ToArray();
            var result = Map(json.DeserializeObject(await Api("/api/monitor/recovery/fix", "POST", new { confirmation = "FIX ERRORS", failedConnections = failed })));
            summary.Text = S(Value(result, "message")); summary.ForeColor = Color.DarkGoldenrod;
            BeginRestartProgressWorkflow(false, "Controlled recovery started; waiting for its restart run.");
        }
        catch (Exception error) { summary.Text = "Super-user recovery blocked or failed: " + error.Message; summary.ForeColor = Color.Firebrick; repairInProgress = false; fixErrorsButton.Enabled = true; }
        await Task.Delay(1000); await RefreshAll(); repairInProgress = false;
    }

    private void SetServiceControls()
    {
        var enabled = !restartInProgress && !serviceActionInProgress;
        startServiceButton.Enabled = enabled && !serviceOnline;
        restartServiceButton.Enabled = enabled && serviceOnline;
        stopServiceButton.Enabled = enabled && serviceOnline;
        if (trayStartService != null) trayStartService.Enabled = enabled && !serviceOnline;
        if (trayRestartService != null) trayRestartService.Enabled = enabled && serviceOnline;
        if (trayStopService != null) trayStopService.Enabled = enabled && serviceOnline;
    }

    private void BeginRestartProgressWorkflow(bool launchRestart, string initialMessage)
    {
        if (restartInProgress) { ShowRestartProgress(); return; }
        restartInProgress = true; restartProgressStartedAt = DateTime.UtcNow; restartProgressRunId = "";
        SetServiceControls(); ShowRestartProgress(); restartProgressSummary.Text = initialMessage; restartProgressSummary.ForeColor = Color.DarkGoldenrod; restartProgressBar.Value = 0;
        restartProgressBox.Text = "Waiting for durable restart state and logs..." + Environment.NewLine;
        if (launchRestart && !RunHostScript("restart-app.ps1", requireElevation: true))
        {
            FinishRestartProgress(false, "Restart could not start. Check the Windows permission prompt or the monitor log.");
            return;
        }
        restartProgressTimer.Start(); var ignored = RefreshRestartProgress();
    }

    private void ShowRestartProgress()
    {
        if (restartProgressWindow == null || restartProgressWindow.IsDisposed)
        {
            restartProgressWindow = new Form { Text = "OptiLens Local Restart Progress", ClientSize = new Size(820, 560), StartPosition = FormStartPosition.CenterParent, MinimizeBox = true };
            restartProgressSummary = new Label { Text = "Preparing restart…", Dock = DockStyle.Top, Height = 34, Padding = new Padding(10, 8, 10, 0), ForeColor = Color.DarkGoldenrod };
            restartProgressBar = new ProgressBar { Dock = DockStyle.Top, Height = 22, Minimum = 0, Maximum = 100, Style = ProgressBarStyle.Continuous };
            restartProgressBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill, Font = new Font("Consolas", 9) };
            restartProgressWindow.Controls.Add(restartProgressBox); restartProgressWindow.Controls.Add(restartProgressBar); restartProgressWindow.Controls.Add(restartProgressSummary);
            restartProgressWindow.Padding = new Padding(12);
            restartProgressBox.AccessibleName = "restart progress log";
            ApplyMonitorAppearance(restartProgressWindow);
        }
        restartProgressWindow.Show(); restartProgressWindow.BringToFront();
    }

    private static string ReadTail(string path, int maximumCharacters)
    {
        try { using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) { var length = Math.Min(stream.Length, maximumCharacters * 2L); stream.Seek(-length, SeekOrigin.End); using (var reader = new StreamReader(stream)) return reader.ReadToEnd(); } }
        catch { return "(no output yet)"; }
    }

    private async Task RefreshRestartProgress()
    {
        if (!restartInProgress) return;
        try
        {
            IDictionary<string, object> state = null;
            try { state = Map(json.DeserializeObject(File.ReadAllText(Path.Combine(projectRoot, "data", "service-restart-state.json")))); } catch { }
            var restartLog = ReadTail(Path.Combine(projectRoot, "data", "logs", "service-restart.log"), 50000);
            var serverErrors = ReadTail(Path.Combine(projectRoot, "server.err.log"), 50000);
            var combined = "RESTART RUN OUTPUT" + Environment.NewLine + restartLog + Environment.NewLine + Environment.NewLine + "SERVER-ERROR OUTPUT" + Environment.NewLine + serverErrors;
            if (restartProgressBox != null && !string.Equals(restartProgressBox.Tag as string, combined, StringComparison.Ordinal)) { restartProgressBox.Text = combined; restartProgressBox.Tag = combined; restartProgressBox.SelectionStart = restartProgressBox.TextLength; restartProgressBox.ScrollToCaret(); }
            if (state == null) { if ((DateTime.UtcNow - restartProgressStartedAt).TotalSeconds > 180) FinishRestartProgress(false, "Timed out waiting for a durable restart state."); return; }
            var runId = S(Value(state, "runId"));
            if (string.IsNullOrEmpty(restartProgressRunId)) { DateTime updated; if (DateTime.TryParse(S(Value(state, "updatedAt")), out updated) && updated.ToUniversalTime() < restartProgressStartedAt.AddSeconds(-2)) return; restartProgressRunId = runId; }
            if (!string.Equals(restartProgressRunId, runId, StringComparison.Ordinal)) return;
            var percentage = 0; int.TryParse(S(Value(state, "percentage")), out percentage); restartProgressBar.Value = Math.Max(0, Math.Min(100, percentage));
            var phase = S(Value(state, "phase")).Replace("_", " "); var message = S(Value(state, "message")); var stateName = S(Value(state, "state"));
            restartProgressSummary.Text = string.IsNullOrEmpty(phase) ? message : phase + " — " + message;
            restartProgressSummary.ForeColor = stateName == "failed" ? Color.Firebrick : stateName == "completed" ? Color.ForestGreen : Color.DarkGoldenrod;
            if (stateName == "completed") FinishRestartProgress(true, message);
            else if (stateName == "failed") FinishRestartProgress(false, string.IsNullOrEmpty(S(Value(state, "error"))) ? message : S(Value(state, "error")));
            else if ((DateTime.UtcNow - restartProgressStartedAt).TotalSeconds > 180) FinishRestartProgress(false, "Timed out waiting for the restart to complete.");
        }
        catch (Exception error) { if (restartProgressSummary != null) { restartProgressSummary.Text = "Restart progress read failed: " + error.Message; restartProgressSummary.ForeColor = Color.Firebrick; } }
        await Task.CompletedTask;
    }

    private void FinishRestartProgress(bool succeeded, string message)
    {
        restartProgressTimer.Stop(); restartInProgress = false; SetServiceControls();
        if (restartProgressSummary != null) { restartProgressSummary.Text = message; restartProgressSummary.ForeColor = succeeded ? Color.ForestGreen : Color.Firebrick; }
        summary.Text = succeeded ? "OptiLens Local restart completed." : "OptiLens Local restart failed: " + message; summary.ForeColor = succeeded ? Color.ForestGreen : Color.Firebrick;
        var ignored = RefreshAll();
    }
    private async void ShowMonitorWindow()
    {
        ShowInTaskbar = true;
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
        await CheckUpdates();
    }

    private void HideToTray()
    {
        if (!exitRequested)
        {
            Hide();
            ShowInTaskbar = false;
            Log("healthy startup hidden to tray");
        }
    }

    private void OnFormClosing(object sender, FormClosingEventArgs eventArgs)
    {
        if (!exitRequested && eventArgs.CloseReason == CloseReason.UserClosing)
        {
            eventArgs.Cancel = true;
            Hide();
            ShowInTaskbar = false;
            Log("hidden to tray");
        }
    }

    private async Task RefreshSource()
    {
        try
        {
            var health = Map(json.DeserializeObject(await Api("/api/health")));
            var source = Map(Value(health, "sourceDatabase"));
            sourceStatus.Text = "Direct MSSQL: " + S(Value(source, "state")); sourceStatus.ForeColor = ColorFor(S(Value(source, "state")));
            sourceParity.Text = "Mirror, PSQL, ODBC, and Access connections are retired.";
            sourceParity.ForeColor = Color.ForestGreen;
            sourceMessage.Text = S(Value(source, "detail"));
        }
        catch (Exception error) { sourceStatus.Text = "Source backend unavailable"; sourceStatus.ForeColor = Color.Firebrick; sourceMessage.Text = error.Message; }
    }

    private async Task RefreshSyncStatus()
    {
        try
        {
            var status = Map(json.DeserializeObject(await Api("/api/monitor/innovations-sync/status")));
            syncStatus.Text = "Sync: " + S(Value(status, "state")) + " — " + S(Value(status, "detail"));
            syncCredentials.Text = Convert.ToBoolean(Value(status, "credentialsConfigured")) ? "Credentials: persisted" : "Credentials: missing";
            syncStatus.ForeColor = ColorFor(S(Value(status, "state")));
        }
        catch (Exception error) { syncStatus.Text = "Sync status unavailable: " + error.Message; syncStatus.ForeColor = Color.Firebrick; }
    }

    private async Task RefreshRxAliasSyncStatus()
    {
        try
        {
            var status = Map(json.DeserializeObject(await Api("/api/monitor/rx-alias-sync/status")));
            rxAliasSyncMessage.Text = "RX aliases: " + S(Value(status, "state")) + " — " + S(Value(status, "detail"));
            rxAliasSyncMessage.ForeColor = ColorFor(S(Value(status, "state")));
            rxAliasSyncButton.Enabled = true;
        }
        catch (Exception error) { rxAliasSyncMessage.Text = "RX alias sync status unavailable: " + error.Message; rxAliasSyncMessage.ForeColor = Color.Firebrick; }
    }

    private async Task RefreshQboInvoiceSyncStatus()
    {
        try
        {
            var status = Map(json.DeserializeObject(await Api("/api/monitor/qbo-invoice-sync/status")));
            var state = S(Value(status, "state"));
            var row = new ListViewItem(S(Value(status, "name")));
            row.SubItems.Add(state.ToUpperInvariant());
            row.SubItems.Add(S(Value(status, "detail")));
            row.ForeColor = ColorFor(state);
            connections.Items.Add(row);
        }
        catch (Exception error)
        {
            var row = new ListViewItem("Innovations → QuickBooks invoices");
            row.SubItems.Add("ERROR");
            row.SubItems.Add("Status unavailable: " + error.Message);
            row.ForeColor = Color.Firebrick;
            connections.Items.Add(row);
        }
    }

    private async Task RefreshTlsStatus()
    {
        try
        {
            using (var store = new X509Store(StoreName.My, StoreLocation.LocalMachine))
            {
                store.Open(OpenFlags.ReadOnly);
                var root = store.Certificates.Cast<X509Certificate2>().FirstOrDefault(c => c.FriendlyName == "OptiLens Local Root CA");
                dnsConsoleButton.Enabled = renewCertificateButton.Enabled = root != null && root.HasPrivateKey;
                var rootFile = Path.Combine(projectRoot, "data", "certificates", "OptiLens-Local-Root-CA.cer");
                using (var publicRoot = root == null && File.Exists(rootFile) ? new X509Certificate2(rootFile) : null)
                {
                    var displayedRoot = root ?? publicRoot;
                    localCaStatus.Text = displayedRoot == null ? "OptiLens root CA: unavailable" :
                        (root == null ? "Public root CA: expires " : "Local CA: expires ") + displayedRoot.NotAfter.ToShortDateString();
                    localCaStatus.ForeColor = displayedRoot == null || displayedRoot.NotAfter <= DateTime.Now ? Color.Firebrick : Color.ForestGreen;
                }
            }
            var request = (HttpWebRequest)WebRequest.Create("https://optilens.cv.net/api/health/live");
            request.AllowAutoRedirect = false;
            using (var timeout = new System.Threading.CancellationTokenSource(TimeSpan.FromSeconds(5)))
            using (timeout.Token.Register(request.Abort))
            using (var response = (HttpWebResponse)await request.GetResponseAsync())
            {
                if (response.StatusCode != HttpStatusCode.OK || request.ServicePoint.Certificate == null)
                    throw new InvalidOperationException("The site did not return a verified HTTPS health response.");
                using (var leaf = new X509Certificate2(request.ServicePoint.Certificate))
                {
                    httpsStatus.Text = "HTTPS verified: optilens.cv.net, expires " + leaf.NotAfter.ToShortDateString();
                    httpsStatus.ForeColor = leaf.NotAfter < DateTime.Now.AddDays(30) ? Color.Firebrick : Color.ForestGreen;
                }
            }
        }
        catch (Exception error) { httpsStatus.Text = "HTTPS status unavailable: " + error.Message; httpsStatus.ForeColor = Color.Firebrick; }
    }

    private async Task StartRxAliasSync()
    {
        try { rxAliasSyncButton.Enabled = false; await Api("/api/monitor/rx-alias-sync/run", "POST", new { }); rxAliasSyncMessage.Text = "RX alias sync started."; }
        catch (Exception error) { rxAliasSyncMessage.Text = "RX alias sync failed to start: " + error.Message; rxAliasSyncMessage.ForeColor = Color.Firebrick; }
        await RefreshRxAliasSyncStatus();
    }

    private async Task RunSelfTest()
    {
        try { resultBox.Text = json.Serialize(json.DeserializeObject(await Api("/api/monitor/innovations-sync/selftest", "POST", new { account = accountBox.Text }))); }
        catch (Exception error) { resultBox.Text = "Self-test failed: " + error.Message; }
    }

    private async Task RunSync(bool commit)
    {
        var entities = entityChecks.Values.Where(c => c.Checked).Select(c => S(c.Tag)).ToArray();
        if (entities.Length == 0) { resultBox.Text = "Select at least one entity."; return; }
        if (commit && MessageBox.Show("Write the selected Innovations data to Classic Visions now?", "Confirm sync", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        try {
            var run = Map(json.DeserializeObject(await Api("/api/monitor/innovations-sync/run", "POST", new { commit = commit, entities = entities, suppressStatementEmails = suppressEmails.Checked })));
            resultBox.Text = (commit ? "Sync" : "Dry run") + " started (process " + S(Value(run, "pid")) + "). Follow its progress in the sync log below.";
            await RefreshSyncStatus(); await RefreshLogs();
        }
        catch (Exception error) { resultBox.Text = "Sync failed: " + error.Message; }
    }

    private async Task RefreshLogs()
    {
        try
        {
            var data = Map(json.DeserializeObject(await Api("/api/monitor/innovations-sync/logs?limit=30")));
            var entries = Value(data, "events") as object[] ?? new object[0];
            var text = string.Join(Environment.NewLine, entries.Reverse().Select(entry => {
                var item = Map(entry);
                DateTimeOffset time;
                var stamp = DateTimeOffset.TryParse(S(Value(item, "at")), out time) ? time.LocalDateTime.ToString("MMM d HH:mm:ss") : "";
                var outcome = Value(item, "ok") is bool ? ((bool)Value(item, "ok") ? " [OK]" : " [Failed]") : "";
                return (stamp + "  " + S(Value(item, "event")) + " " +
                    S(Value(item, "tier")) + outcome + " " + S(Value(item, "error"))).Trim();
            }));
            if (logsBox.Text != text) logsBox.Text = text;
        }
        catch (Exception error) { logsBox.Text = "Logs unavailable: " + error.Message; }
    }

    private static bool IsElevated()
    {
        using (var identity = WindowsIdentity.GetCurrent())
        {
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
    }

    private async Task<string> RunCapturedHostScript(string name, string arguments, int timeoutMs, bool requireElevation = false)
    {
        var script = Path.Combine(projectRoot, "scripts", name);
        var powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
        var args = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File \"" + script +
            "\" -ProjectRoot \"" + projectRoot + "\" " + arguments;
        var info = new ProcessStartInfo(powershell, args) {
            WorkingDirectory = projectRoot, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8
        };
        if (requireElevation && !IsElevated())
        {
            return await Task.Run(() => {
                var elevated = new ProcessStartInfo(powershell, args) {
                    WorkingDirectory = projectRoot, UseShellExecute = true, Verb = "runas",
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using (var process = Process.Start(elevated))
                {
                    if (!process.WaitForExit(timeoutMs)) throw new TimeoutException(name + " did not finish in time.");
                    if (process.ExitCode != 0) throw new InvalidOperationException(name + " exited with code " + process.ExitCode + ".");
                    return "";
                }
            });
        }
        return await Task.Run(async delegate {
            using (var process = Process.Start(info))
            {
                var output = process.StandardOutput.ReadToEndAsync();
                var errors = process.StandardError.ReadToEndAsync();
                if (!process.WaitForExit(timeoutMs))
                {
                    if (!process.HasExited) process.Kill();
                    throw new TimeoutException(name + " did not finish in time.");
                }
                var error = (await errors).Trim();
                if (process.ExitCode != 0) throw new InvalidOperationException(
                    string.IsNullOrEmpty(error) ? name + " exited with code " + process.ExitCode : error);
                return await output;
            }
        });
    }

    private async Task SetServiceRunning(bool start)
    {
        if (serviceActionInProgress || restartInProgress) return;
        serviceActionInProgress = true;
        SetServiceControls();
        summary.Text = start ? "Starting OptiLens Local…" : "Shutting down OptiLens Local…";
        string error = null;
        try
        {
            await RunCapturedHostScript(start ? "start-app.ps1" : "stop-app.ps1",
                "-Port " + port + (start ? "" : " -Intentional"), 90000, requireElevation: true);
        }
        catch (Exception exception)
        {
            error = exception.Message;
            Log("service action failed: " + error);
        }
        finally { serviceActionInProgress = false; }
        await RefreshAll();
        if (error != null) MessageBox.Show(this, error, "OptiLens service action failed", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    private bool RunHostScript(string name, bool intentionalStop = false, string extraArguments = "", bool requireElevation = false)
    {
        try
        {
            var script = Path.Combine(projectRoot, "scripts", name);
            if (!File.Exists(script)) throw new FileNotFoundException("Host script is missing.", name);
            var powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
            var args = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"" + script + "\" -ProjectRoot \"" + projectRoot + "\" -Port " + port + (intentionalStop ? " -Intentional" : "") + " " + extraArguments;
            bool elevate = requireElevation && !IsElevated();
            var info = new ProcessStartInfo(powershell, args) {
                WorkingDirectory = projectRoot, CreateNoWindow = !elevate, UseShellExecute = elevate,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            if (elevate) info.Verb = "runas";
            Process.Start(info).Dispose();
            return true;
        }
        catch (Exception error)
        {
            Log("failed to launch script " + name + ": " + error.Message);
            return false;
        }
    }

    private static Color ColorFor(string state) { return state == "online" || state == "enabled" || state == "ready-for-import" ? Color.ForestGreen : state == "warning" || state == "credentials-needed" || state == "setup-needed" || state == "discovered" ? Color.DarkGoldenrod : Color.Firebrick; }

    private static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(monitorLog));
            File.AppendAllText(monitorLog, DateTime.UtcNow.ToString("o") + " " + message + Environment.NewLine);
        }
        catch { }
    }

    [STAThread]
    public static void Main(string[] args)
    {
        try
        {
            // The compiler otherwise defaults this executable to legacy TLS.
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            var root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var port = 8080;
            var trayMode = false;
            for (var i = 0; i < args.Length - 1; i++) if (args[i] == "--port") int.TryParse(args[i + 1], out port);
            trayMode = args.Any(arg => arg == "--tray" || arg == "--background");
            Log("Main starting port " + port + " root " + root);
            using (var showSignal = CreateShowSignal())
            using (var mutex = new System.Threading.Mutex(false, "Global\\OptiLensLocalHostTray"))
            {
                bool hasHandle = false;
                try
                {
                    hasHandle = mutex.WaitOne(0, false);
                }
                catch (System.Threading.AbandonedMutexException)
                {
                    hasHandle = true;
                    Log("recovered abandoned mutex from previous monitor instance");
                }

                if (!hasHandle)
                {
                    try { showSignal.Set(); } catch { }
                    Log("another instance is running; requested it open the monitor");
                    return;
                }
                try
                {
                    Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                    Application.ThreadException += (sender, e) => Log("UI thread exception: " + e.Exception);
                    AppDomain.CurrentDomain.UnhandledException += (sender, e) => Log("AppDomain unhandled exception: " + e.ExceptionObject);

                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    Log("starting Application.Run");
                    Application.Run(new OptiLensHostMonitor(root, port, showSignal, !trayMode));
                    Log("Application.Run ended normally");
                }
                finally
                {
                    try { mutex.ReleaseMutex(); } catch { }
                }
            }
        }
        catch (Exception error)
        {
            Log("fatal " + error);
            throw;
        }
    }

    private static System.Threading.EventWaitHandle CreateShowSignal()
    {
        try { return new System.Threading.EventWaitHandle(false, System.Threading.EventResetMode.AutoReset, "Global\\OptiLensLocalHostMonitorShow"); }
        catch (UnauthorizedAccessException)
        {
            Log("Global show signal unavailable; using session-local signal");
            return new System.Threading.EventWaitHandle(false, System.Threading.EventResetMode.AutoReset, "OptiLensLocalHostMonitorShow");
        }
    }
}
