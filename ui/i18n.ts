/**
 * Internationalization (i18n) support for the MCP plugin.
 *
 * Uses Blockbench's built-in translation system:
 * - Language.addTranslations(langCode, { key: value }) to register translations
 * - tl('key') or tl('key', variables) to get translated strings
 *
 * Translation keys follow the pattern: mcp.<section>.<item>
 */

// English translations (fallback)
const en: Record<string, string> = {
  // Panel sections
  "mcp.panel.sessions": "Sessions",
  "mcp.panel.server": "Server",
  "mcp.panel.tools": "Tools",
  "mcp.panel.resources": "Resources",
  "mcp.panel.prompts": "Prompts (deprecated)",

  // Sessions section
  "mcp.sessions.no_clients": "No clients connected",

  // Server section
  "mcp.server.name": "Server Name",
  "mcp.server.version": "Server Version",
  "mcp.server.connected_clients": "Connected Clients",

  // Filter UI
  "mcp.filter.tools_placeholder": "Filter tools...",
  "mcp.filter.resources_placeholder": "Filter resources...",
  "mcp.filter.prompts_placeholder": "Filter prompts...",
  "mcp.filter.show_experimental": "Show Experimental",

  // Empty states
  "mcp.tools.no_match": "No tools match your filter.",
  "mcp.tools.none_available": "No tools available.",
  "mcp.resources.no_match": "No resources match your filter.",
  "mcp.resources.none_available": "No resources available.",
  "mcp.prompts.no_match": "No prompts match your filter.",
  "mcp.prompts.none_available": "No prompts available.",

  // Prompts
  "mcp.prompts.argument_count": "%0 argument",
  "mcp.prompts.argument_count_plural": "%0 arguments",

  // Tooltips
  "mcp.tooltip.click_to_test": "Click to test %0",
  "mcp.tooltip.plugin_tool": "Provided by the %0 plugin",
  "mcp.tooltip.click_to_preview": "Click to preview %0",
  "mcp.tooltip.click_to_view_panel": "Click to view MCP panel",

  // Status bar
  "mcp.status.experimental_tooltip": "This tool is experimental",
  "mcp.status.server": "MCP Server",
  "mcp.status.server_one_client": "MCP Server (1 client)",
  "mcp.status.server_clients": "MCP Server (%0 clients)",

  // Settings
  "mcp.settings.instructions_name": "MCP System Instructions",
  "mcp.settings.instructions_desc": "Sent to MCP clients when they connect, as the server instructions. Leave empty to send none. Applies to new sessions.",
  "mcp.settings.port_name": "MCP Server Port",
  "mcp.settings.port_desc": "Port for the MCP server.",
  "mcp.settings.host_name": "MCP Server Host",
  "mcp.settings.host_desc": "Address the MCP server listens on. \"localhost\" (default) accepts connections from this computer only. Use 0.0.0.0 or :: only if other computers must connect: anyone who can reach the port can then control Blockbench. Reload the plugin to apply.",
  "mcp.settings.endpoint_name": "MCP Server Endpoint",
  "mcp.settings.endpoint_desc": "Endpoint for the MCP server.",
  "mcp.settings.skill_cdn_name": "Enable Skill CDN",
  "mcp.settings.skill_cdn_desc": "If a requested skill file is missing locally, download it from jsDelivr. If delivery fails, try GitHub at the same pinned commit.",
  "mcp.settings.session_timeout_name": "Session Inactivity Timeout (minutes)",
  "mcp.settings.session_timeout_desc": "Disconnect MCP sessions after this many minutes of inactivity. Lower values free resources faster; higher values tolerate idle clients.",
  "mcp.settings.sse_heartbeat_name": "SSE Heartbeat Interval (seconds)",
  "mcp.settings.sse_heartbeat_desc": "Send keep-alive comments on streaming responses to prevent proxies/firewalls from closing idle connections. Set to 0 to disable.",
  "mcp.settings.scratchpad_name": "Enable AI Scratchpad",
  "mcp.settings.scratchpad_desc": "Adds an AI Scratchpad mode where agents can model without the format's guardrails (cube size limits, rotation limits and snapping, integer sizes). Guardrails are restored when leaving the mode; existing geometry is not clamped.",
  "mcp.settings.disclose_ai_name": "Disclose AI Usage",
  "mcp.settings.disclose_ai_desc": "Stamps ai_used and ai_agents onto a project the first time an MCP tool writes to it, so saved .bbmodel files record which AI clients edited them.",
  "mcp.settings.risky_eval_name": "Enable risky_eval",
  "mcp.settings.risky_eval_desc": "Publishes the risky_eval tool, which runs any JavaScript an MCP client sends with this plugin's permissions. Disable to hide it from clients and refuse its calls.",

  // Panel toolbar
  "mcp.toolbar.show_experimental": "Show Experimental",
  "mcp.toolbar.show_experimental_desc": "Include experimental tools and prompts in the MCP panel lists.",
  "mcp.toolbar.ai_used": "AI used",
  "mcp.toolbar.ai_used_desc": "An MCP client modified this project. Click to open the project settings.",

  // Scratchpad mode
  "mcp.mode.ai_scratchpad": "AI Scratchpad",

  // Project properties
  "mcp.project.ai_used": "AI Used",
  "mcp.project.ai_used_desc": "An MCP client modified this project.",
  "mcp.project.ai_agents": "AI Agents",
  "mcp.project.ai_agents_desc": "MCP clients that modified this project.",

  // Tool test dialog
  "mcp.dialog.result_title": "Result: %0",
  "mcp.dialog.no_parameters": "This tool has no parameters.",
  "mcp.dialog.run_tool": "Run Tool",
  "mcp.dialog.copy_input": "Copy Input",
  "mcp.dialog.cancel": "Cancel",
  "mcp.dialog.close": "Close",
  "mcp.dialog.json_array_placeholder": "Enter JSON array, e.g. [1, 2, 3]",
  "mcp.dialog.json_object_placeholder": "Enter JSON object",
  "mcp.dialog.input_copied": "Input copied to clipboard",
  "mcp.dialog.copy_failed": "Failed to copy to clipboard",
  "mcp.dialog.running_tool": "Running tool...",
  "mcp.dialog.tool_not_found": "Tool \"%0\" not found",

  // Prompt preview dialog
  "mcp.dialog.prompt_title": "Prompt: %0",
  "mcp.dialog.copy": "Copy",
  "mcp.dialog.prompt_copied": "Prompt copied to clipboard",
  "mcp.dialog.no_arguments": "This prompt has no arguments.",
  "mcp.dialog.generate_prompt": "Generate Prompt",
  "mcp.dialog.generating_prompt": "Generating prompt...",
  "mcp.dialog.prompt_not_found": "Prompt \"%0\" not found",
  "mcp.dialog.role_user": "User",
  "mcp.dialog.role_assistant": "Assistant",

  // Prompt override dialog
  "mcp.dialog.edit_override": "Edit Override",
  "mcp.dialog.save_override": "Save Override",
  "mcp.dialog.reset_to_default": "Reset to Default",
  "mcp.dialog.override_saved": "Custom prompt override saved",
  "mcp.dialog.override_reset": "Prompt reset to default",
  "mcp.dialog.using_custom": "Using: Custom Override",
  "mcp.dialog.using_default": "Using: Default (v%0)",
  "mcp.prompts.custom_badge": "custom",

  // Tool manager
  "mcp.settings.tools_name": "Manage MCP Tools",
  "mcp.settings.tools_desc": "Choose which tools MCP clients can see, by category. Fewer tools use fewer tokens.",
  "mcp.tool_manager.intro": "Tools you turn off are hidden from MCP clients in every project. Tools left on still appear only when they fit the open project.",
  "mcp.tool_manager.all_on": "Turn all on",
  "mcp.tool_manager.all_off": "Turn all off",
  "mcp.tool_manager.shown_on": "Turn shown on",
  "mcp.tool_manager.shown_off": "Turn shown off",
  "mcp.tool_manager.save_failed": "Could not save. This choice lasts until Blockbench restarts.",
  "mcp.tool_manager.count": "%0 of %1 tools on",
};

// German translations
const de: Record<string, string> = {
  // Panel sections
  "mcp.panel.sessions": "Sitzungen",
  "mcp.panel.server": "Server",
  "mcp.panel.tools": "Werkzeuge",
  "mcp.panel.resources": "Ressourcen",
  "mcp.panel.prompts": "Prompts (veraltet)",

  // Sessions section
  "mcp.sessions.no_clients": "Keine Clients verbunden",

  // Server section
  "mcp.server.name": "Servername",
  "mcp.server.version": "Serverversion",
  "mcp.server.connected_clients": "Verbundene Clients",

  // Filter UI
  "mcp.filter.tools_placeholder": "Werkzeuge filtern...",
  "mcp.filter.resources_placeholder": "Ressourcen filtern...",
  "mcp.filter.prompts_placeholder": "Prompts filtern...",
  "mcp.filter.show_experimental": "Experimentelle anzeigen",

  // Empty states
  "mcp.tools.no_match": "Keine Werkzeuge entsprechen Ihrem Filter.",
  "mcp.tools.none_available": "Keine Werkzeuge verfügbar.",
  "mcp.resources.no_match": "Keine Ressourcen entsprechen Ihrem Filter.",
  "mcp.resources.none_available": "Keine Ressourcen verfügbar.",
  "mcp.prompts.no_match": "Keine Prompts entsprechen Ihrem Filter.",
  "mcp.prompts.none_available": "Keine Prompts verfügbar.",

  // Prompts
  "mcp.prompts.argument_count": "%0 Argument",
  "mcp.prompts.argument_count_plural": "%0 Argumente",

  // Tooltips
  "mcp.tooltip.click_to_test": "Klicken zum Testen von %0",
  "mcp.tooltip.plugin_tool": "Bereitgestellt vom Plugin %0",
  "mcp.tooltip.click_to_preview": "Klicken zur Vorschau von %0",
  "mcp.tooltip.click_to_view_panel": "Klicken zum Anzeigen des MCP-Panels",

  // Status bar
  "mcp.status.experimental_tooltip": "Dieses Werkzeug ist experimentell",
  "mcp.status.server": "MCP Server",
  "mcp.status.server_one_client": "MCP Server (1 Client)",
  "mcp.status.server_clients": "MCP Server (%0 Clients)",

  // Settings
  "mcp.settings.instructions_name": "MCP Systemanweisungen",
  "mcp.settings.instructions_desc": "Wird MCP-Clients beim Verbinden als Server-Anweisungen gesendet. Leer lassen, um keine zu senden. Gilt für neue Sitzungen.",
  "mcp.settings.port_name": "MCP Server Port",
  "mcp.settings.port_desc": "Port für den MCP-Server.",
  "mcp.settings.host_name": "MCP-Server-Host",
  "mcp.settings.host_desc": "Adresse, auf der der MCP-Server lauscht. \"localhost\" (Standard) nimmt nur Verbindungen von diesem Computer an. Verwende 0.0.0.0 oder :: nur, wenn sich andere Computer verbinden müssen: Wer den Port erreicht, kann dann Blockbench steuern. Zum Übernehmen das Plugin neu laden.",
  "mcp.settings.endpoint_name": "MCP Server Endpunkt",
  "mcp.settings.endpoint_desc": "Endpunkt für den MCP-Server.",
  "mcp.settings.skill_cdn_name": "Skill-CDN aktivieren",
  "mcp.settings.skill_cdn_desc": "Angeforderte Skill-Dateien, die im lokalen Cache fehlen, von jsDelivr herunterladen. Falls der Download fehlschlägt, denselben Commit auf GitHub verwenden.",
  "mcp.settings.session_timeout_name": "Sitzungs-Inaktivitäts-Timeout (Minuten)",
  "mcp.settings.session_timeout_desc": "MCP-Sitzungen nach dieser Anzahl von Minuten Inaktivität trennen. Niedrigere Werte geben Ressourcen schneller frei; höhere Werte tolerieren inaktive Clients.",
  "mcp.settings.sse_heartbeat_name": "SSE-Heartbeat-Intervall (Sekunden)",
  "mcp.settings.sse_heartbeat_desc": "Sendet Keep-Alive-Kommentare auf Streaming-Antworten, um zu verhindern, dass Proxys/Firewalls inaktive Verbindungen schließen. Auf 0 setzen zum Deaktivieren.",
  "mcp.settings.risky_eval_name": "risky_eval aktivieren",
  "mcp.settings.risky_eval_desc": "Stellt das Werkzeug risky_eval bereit, das beliebiges JavaScript eines MCP-Clients mit den Berechtigungen dieses Plugins ausführt. Deaktivieren, um es vor Clients zu verbergen und Aufrufe abzulehnen.",

  // Tool test dialog
  "mcp.dialog.result_title": "Ergebnis: %0",
  "mcp.dialog.no_parameters": "Dieses Werkzeug hat keine Parameter.",
  "mcp.dialog.run_tool": "Werkzeug ausführen",
  "mcp.dialog.copy_input": "Eingabe kopieren",
  "mcp.dialog.cancel": "Abbrechen",
  "mcp.dialog.close": "Schließen",
  "mcp.dialog.json_array_placeholder": "JSON-Array eingeben, z.B. [1, 2, 3]",
  "mcp.dialog.json_object_placeholder": "JSON-Objekt eingeben",
  "mcp.dialog.input_copied": "Eingabe in Zwischenablage kopiert",
  "mcp.dialog.copy_failed": "Kopieren in Zwischenablage fehlgeschlagen",
  "mcp.dialog.running_tool": "Werkzeug wird ausgeführt...",
  "mcp.dialog.tool_not_found": "Werkzeug \"%0\" nicht gefunden",

  // Prompt preview dialog
  "mcp.dialog.prompt_title": "Prompt: %0",
  "mcp.dialog.copy": "Kopieren",
  "mcp.dialog.prompt_copied": "Prompt in Zwischenablage kopiert",
  "mcp.dialog.no_arguments": "Dieser Prompt hat keine Argumente.",
  "mcp.dialog.generate_prompt": "Prompt generieren",
  "mcp.dialog.generating_prompt": "Prompt wird generiert...",
  "mcp.dialog.prompt_not_found": "Prompt \"%0\" nicht gefunden",
  "mcp.dialog.role_user": "Benutzer",
  "mcp.dialog.role_assistant": "Assistent",

  // Prompt override dialog
  "mcp.dialog.edit_override": "Override bearbeiten",
  "mcp.dialog.save_override": "Override speichern",
  "mcp.dialog.reset_to_default": "Auf Standard zurücksetzen",
  "mcp.dialog.override_saved": "Benutzerdefiniertes Prompt-Override gespeichert",
  "mcp.dialog.override_reset": "Prompt auf Standard zurückgesetzt",
  "mcp.dialog.using_custom": "Verwendet: Benutzerdefiniert",
  "mcp.dialog.using_default": "Verwendet: Standard (v%0)",
  "mcp.prompts.custom_badge": "custom",

  // Tool manager
  "mcp.settings.tools_name": "MCP-Werkzeuge verwalten",
  "mcp.settings.tools_desc": "Wählen Sie nach Kategorie, welche Werkzeuge MCP-Clients sehen. Weniger Werkzeuge verbrauchen weniger Tokens.",
  "mcp.tool_manager.intro": "Ausgeschaltete Werkzeuge sind in jedem Projekt vor MCP-Clients verborgen. Eingeschaltete erscheinen weiterhin nur, wenn sie zum geöffneten Projekt passen.",
  "mcp.tool_manager.all_on": "Alle einschalten",
  "mcp.tool_manager.all_off": "Alle ausschalten",
  "mcp.tool_manager.shown_on": "Angezeigte einschalten",
  "mcp.tool_manager.shown_off": "Angezeigte ausschalten",
  "mcp.tool_manager.save_failed": "Speichern fehlgeschlagen. Diese Auswahl gilt nur bis zum Neustart von Blockbench.",
  "mcp.tool_manager.count": "%0 von %1 Werkzeugen eingeschaltet",
};

// Japanese translations
const ja: Record<string, string> = {
  // Panel sections
  "mcp.panel.sessions": "セッション",
  "mcp.panel.server": "サーバー",
  "mcp.panel.tools": "ツール",
  "mcp.panel.resources": "リソース",
  "mcp.panel.prompts": "プロンプト（非推奨）",

  // Sessions section
  "mcp.sessions.no_clients": "クライアントが接続されていません",

  // Server section
  "mcp.server.name": "サーバー名",
  "mcp.server.version": "サーバーバージョン",
  "mcp.server.connected_clients": "接続中のクライアント",

  // Filter UI
  "mcp.filter.tools_placeholder": "ツールを検索...",
  "mcp.filter.resources_placeholder": "リソースを検索...",
  "mcp.filter.prompts_placeholder": "プロンプトを検索...",
  "mcp.filter.show_experimental": "実験的を表示",

  // Empty states
  "mcp.tools.no_match": "フィルターに一致するツールがありません。",
  "mcp.tools.none_available": "利用可能なツールがありません。",
  "mcp.resources.no_match": "フィルターに一致するリソースがありません。",
  "mcp.resources.none_available": "利用可能なリソースがありません。",
  "mcp.prompts.no_match": "フィルターに一致するプロンプトがありません。",
  "mcp.prompts.none_available": "利用可能なプロンプトがありません。",

  // Prompts
  "mcp.prompts.argument_count": "%0 引数",
  "mcp.prompts.argument_count_plural": "%0 引数",

  // Tooltips
  "mcp.tooltip.click_to_test": "クリックして %0 をテスト",
  "mcp.tooltip.plugin_tool": "プラグイン %0 が提供",
  "mcp.tooltip.click_to_preview": "クリックして %0 をプレビュー",
  "mcp.tooltip.click_to_view_panel": "クリックしてMCPパネルを表示",

  // Status bar
  "mcp.status.experimental_tooltip": "このツールは実験的です",
  "mcp.status.server": "MCPサーバー",
  "mcp.status.server_one_client": "MCPサーバー (1クライアント)",
  "mcp.status.server_clients": "MCPサーバー (%0クライアント)",

  // Settings
  "mcp.settings.instructions_name": "MCPシステム指示",
  "mcp.settings.instructions_desc": "MCPクライアントの接続時にサーバーの指示として送信されます。空にすると送信しません。新しいセッションに適用されます。",
  "mcp.settings.port_name": "MCPサーバーポート",
  "mcp.settings.port_desc": "MCPサーバーのポート。",
  "mcp.settings.host_name": "MCPサーバーホスト",
  "mcp.settings.host_desc": "MCPサーバーが待ち受けるアドレス。\"localhost\"（既定）はこのコンピューターからの接続のみを受け付けます。他のコンピューターから接続する必要がある場合のみ 0.0.0.0 または :: を使用してください。ポートに到達できる誰もがBlockbenchを操作できるようになります。反映するにはプラグインを再読み込みしてください。",
  "mcp.settings.endpoint_name": "MCPサーバーエンドポイント",
  "mcp.settings.endpoint_desc": "MCPサーバーのエンドポイント。",
  "mcp.settings.skill_cdn_name": "スキルCDNを有効化",
  "mcp.settings.skill_cdn_desc": "要求されたスキルファイルがローカルキャッシュにない場合は jsDelivr からダウンロードします。失敗した場合は GitHub の同じコミットから取得します。",
  "mcp.settings.session_timeout_name": "セッション非アクティブタイムアウト (分)",
  "mcp.settings.session_timeout_desc": "この分数の非アクティブ後にMCPセッションを切断します。値が小さいほどリソースを早く解放し、大きいほどアイドルクライアントを許容します。",
  "mcp.settings.sse_heartbeat_name": "SSEハートビート間隔 (秒)",
  "mcp.settings.sse_heartbeat_desc": "ストリーミング応答にキープアライブコメントを送信し、プロキシ/ファイアウォールがアイドル接続を閉じるのを防ぎます。0に設定すると無効になります。",
  "mcp.settings.risky_eval_name": "risky_evalを有効化",
  "mcp.settings.risky_eval_desc": "MCPクライアントが送信した任意のJavaScriptをこのプラグインの権限で実行するrisky_evalツールを公開します。無効にするとクライアントから隠され、呼び出しは拒否されます。",

  // Tool test dialog
  "mcp.dialog.result_title": "結果: %0",
  "mcp.dialog.no_parameters": "このツールにはパラメータがありません。",
  "mcp.dialog.run_tool": "ツールを実行",
  "mcp.dialog.copy_input": "入力をコピー",
  "mcp.dialog.cancel": "キャンセル",
  "mcp.dialog.close": "閉じる",
  "mcp.dialog.json_array_placeholder": "JSON配列を入力 (例: [1, 2, 3])",
  "mcp.dialog.json_object_placeholder": "JSONオブジェクトを入力",
  "mcp.dialog.input_copied": "入力をクリップボードにコピーしました",
  "mcp.dialog.copy_failed": "クリップボードへのコピーに失敗しました",
  "mcp.dialog.running_tool": "ツールを実行中...",
  "mcp.dialog.tool_not_found": "ツール \"%0\" が見つかりません",

  // Prompt preview dialog
  "mcp.dialog.prompt_title": "プロンプト: %0",
  "mcp.dialog.copy": "コピー",
  "mcp.dialog.prompt_copied": "プロンプトをクリップボードにコピーしました",
  "mcp.dialog.no_arguments": "このプロンプトには引数がありません。",
  "mcp.dialog.generate_prompt": "プロンプトを生成",
  "mcp.dialog.generating_prompt": "プロンプトを生成中...",
  "mcp.dialog.prompt_not_found": "プロンプト \"%0\" が見つかりません",
  "mcp.dialog.role_user": "ユーザー",
  "mcp.dialog.role_assistant": "アシスタント",

  // Prompt override dialog
  "mcp.dialog.edit_override": "オーバーライドを編集",
  "mcp.dialog.save_override": "オーバーライドを保存",
  "mcp.dialog.reset_to_default": "デフォルトに戻す",
  "mcp.dialog.override_saved": "カスタムプロンプトオーバーライドを保存しました",
  "mcp.dialog.override_reset": "プロンプトをデフォルトに戻しました",
  "mcp.dialog.using_custom": "使用中: カスタム",
  "mcp.dialog.using_default": "使用中: デフォルト (v%0)",
  "mcp.prompts.custom_badge": "カスタム",

  // Tool manager
  "mcp.settings.tools_name": "MCPツールの管理",
  "mcp.settings.tools_desc": "MCPクライアントに表示するツールをカテゴリ別に選択します。ツールが少ないほどトークン消費が減ります。",
  "mcp.tool_manager.intro": "オフにしたツールは、すべてのプロジェクトでMCPクライアントから隠されます。オンのツールも、開いているプロジェクトに適合する場合のみ表示されます。",
  "mcp.tool_manager.all_on": "すべてオン",
  "mcp.tool_manager.all_off": "すべてオフ",
  "mcp.tool_manager.shown_on": "表示中をオン",
  "mcp.tool_manager.shown_off": "表示中をオフ",
  "mcp.tool_manager.save_failed": "保存できませんでした。この設定はBlockbenchを再起動するまで有効です。",
  "mcp.tool_manager.count": "%1個中%0個のツールがオン",
};

// Chinese (Simplified) translations
const zh: Record<string, string> = {
  // Panel sections
  "mcp.panel.sessions": "会话",
  "mcp.panel.server": "服务器",
  "mcp.panel.tools": "工具",
  "mcp.panel.resources": "资源",
  "mcp.panel.prompts": "提示词（已弃用）",

  // Sessions section
  "mcp.sessions.no_clients": "没有客户端连接",

  // Server section
  "mcp.server.name": "服务器名称",
  "mcp.server.version": "服务器版本",
  "mcp.server.connected_clients": "已连接客户端",

  // Filter UI
  "mcp.filter.tools_placeholder": "筛选工具...",
  "mcp.filter.resources_placeholder": "筛选资源...",
  "mcp.filter.prompts_placeholder": "筛选提示词...",
  "mcp.filter.show_experimental": "显示实验性",

  // Empty states
  "mcp.tools.no_match": "没有匹配的工具。",
  "mcp.tools.none_available": "没有可用的工具。",
  "mcp.resources.no_match": "没有匹配的资源。",
  "mcp.resources.none_available": "没有可用的资源。",
  "mcp.prompts.no_match": "没有匹配的提示词。",
  "mcp.prompts.none_available": "没有可用的提示词。",

  // Prompts
  "mcp.prompts.argument_count": "%0 个参数",
  "mcp.prompts.argument_count_plural": "%0 个参数",

  // Tooltips
  "mcp.tooltip.click_to_test": "点击测试 %0",
  "mcp.tooltip.plugin_tool": "由插件 %0 提供",
  "mcp.tooltip.click_to_preview": "点击预览 %0",
  "mcp.tooltip.click_to_view_panel": "点击查看MCP面板",

  // Status bar
  "mcp.status.experimental_tooltip": "此工具为实验性功能",
  "mcp.status.server": "MCP服务器",
  "mcp.status.server_one_client": "MCP服务器 (1个客户端)",
  "mcp.status.server_clients": "MCP服务器 (%0个客户端)",

  // Settings
  "mcp.settings.instructions_name": "MCP系统指令",
  "mcp.settings.instructions_desc": "在MCP客户端连接时作为服务器指令发送。留空则不发送。对新会话生效。",
  "mcp.settings.port_name": "MCP服务器端口",
  "mcp.settings.port_desc": "MCP服务器的端口。",
  "mcp.settings.host_name": "MCP服务器主机",
  "mcp.settings.host_desc": "MCP服务器监听的地址。\"localhost\"（默认）只接受来自本机的连接。仅在其他计算机必须连接时才使用 0.0.0.0 或 ::：届时任何能访问该端口的人都可以控制Blockbench。重新加载插件后生效。",
  "mcp.settings.endpoint_name": "MCP服务器端点",
  "mcp.settings.endpoint_desc": "MCP服务器的端点。",
  "mcp.settings.skill_cdn_name": "启用技能CDN",
  "mcp.settings.skill_cdn_desc": "当请求的技能文件不在本地缓存中时，从 jsDelivr 下载。如果下载失败，则从 GitHub 的同一提交获取。",
  "mcp.settings.session_timeout_name": "会话非活动超时（分钟）",
  "mcp.settings.session_timeout_desc": "在非活动指定分钟数后断开 MCP 会话。较低的值更快释放资源；较高的值容忍空闲客户端。",
  "mcp.settings.sse_heartbeat_name": "SSE 心跳间隔（秒）",
  "mcp.settings.sse_heartbeat_desc": "在流式响应上发送保活注释，防止代理/防火墙关闭空闲连接。设为 0 表示禁用。",
  "mcp.settings.risky_eval_name": "启用 risky_eval",
  "mcp.settings.risky_eval_desc": "提供 risky_eval 工具，它会以本插件的权限运行 MCP 客户端发送的任意 JavaScript。禁用后该工具对客户端隐藏，调用会被拒绝。",

  // Tool test dialog
  "mcp.dialog.result_title": "结果: %0",
  "mcp.dialog.no_parameters": "此工具没有参数。",
  "mcp.dialog.run_tool": "运行工具",
  "mcp.dialog.copy_input": "复制输入",
  "mcp.dialog.cancel": "取消",
  "mcp.dialog.close": "关闭",
  "mcp.dialog.json_array_placeholder": "输入JSON数组，例如 [1, 2, 3]",
  "mcp.dialog.json_object_placeholder": "输入JSON对象",
  "mcp.dialog.input_copied": "输入已复制到剪贴板",
  "mcp.dialog.copy_failed": "复制到剪贴板失败",
  "mcp.dialog.running_tool": "正在运行工具...",
  "mcp.dialog.tool_not_found": "未找到工具 \"%0\"",

  // Prompt preview dialog
  "mcp.dialog.prompt_title": "提示词: %0",
  "mcp.dialog.copy": "复制",
  "mcp.dialog.prompt_copied": "提示词已复制到剪贴板",
  "mcp.dialog.no_arguments": "此提示词没有参数。",
  "mcp.dialog.generate_prompt": "生成提示词",
  "mcp.dialog.generating_prompt": "正在生成提示词...",
  "mcp.dialog.prompt_not_found": "未找到提示词 \"%0\"",
  "mcp.dialog.role_user": "用户",
  "mcp.dialog.role_assistant": "助手",

  // Prompt override dialog
  "mcp.dialog.edit_override": "编辑覆盖",
  "mcp.dialog.save_override": "保存覆盖",
  "mcp.dialog.reset_to_default": "重置为默认",
  "mcp.dialog.override_saved": "自定义提示词覆盖已保存",
  "mcp.dialog.override_reset": "提示词已重置为默认",
  "mcp.dialog.using_custom": "使用中: 自定义",
  "mcp.dialog.using_default": "使用中: 默认 (v%0)",
  "mcp.prompts.custom_badge": "自定义",

  // Tool manager
  "mcp.settings.tools_name": "管理 MCP 工具",
  "mcp.settings.tools_desc": "按类别选择 MCP 客户端可见的工具。工具越少，消耗的 token 越少。",
  "mcp.tool_manager.intro": "关闭的工具在所有项目中都对 MCP 客户端隐藏。开启的工具仍只在适用于当前项目时显示。",
  "mcp.tool_manager.all_on": "全部开启",
  "mcp.tool_manager.all_off": "全部关闭",
  "mcp.tool_manager.shown_on": "开启显示的工具",
  "mcp.tool_manager.shown_off": "关闭显示的工具",
  "mcp.tool_manager.save_failed": "无法保存。此选择仅在 Blockbench 重启前有效。",
  "mcp.tool_manager.count": "已开启 %0/%1 个工具",
};

// All translations mapped by language code
const translations: Record<string, Record<string, string>> = {
  en,
  de,
  ja,
  zh,
};

/**
 * Registers all MCP plugin translations with Blockbench's language system.
 * Should be called during plugin setup.
 */
export function setupI18n(): void {
  // Always register English first as the fallback
  Language.addTranslations("en", en);

  // Register other languages
  for (const [langCode, strings] of Object.entries(translations)) {
    if (langCode !== "en") {
      Language.addTranslations(langCode, strings);
    }
  }
}

/**
 * Helper to format argument count with proper pluralization
 */
export function formatArgumentCount(count: number): string {
  if (count === 1) {
    return tl("mcp.prompts.argument_count", [count]);
  }
  return tl("mcp.prompts.argument_count_plural", [count]);
}
