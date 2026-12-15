# WorkBuddy 接入市场观察

在同一台 Windows 电脑上启动市场观察和 Chrome 取数桥。连接器通过本机 127.0.0.1 调用工作台，Chrome 仍负责生意参谋登录和取数。连接器返回的明细会进入 WorkBuddy 对话。Excel 保存在本机。

## Windows 一键安装

让 WorkBuddy 在 CMD 中执行下面两行。已克隆仓库时，在原目录更新到 main，再运行第二行里的脚本即可。

```cmd
git clone https://github.com/jinkaibao0529-web/sycm-cli.git "%LOCALAPPDATA%/MarketWorkbenchMCP"
call "%LOCALAPPDATA%/MarketWorkbenchMCP/scripts/install-workbuddy.cmd"
```

脚本根据所在目录生成绝对路径，自动安装 MCP 依赖、备份和合并 WorkBuddy 配置。若本机工作台未运行，脚本会下载已发布的 Windows 安装包，校验后解压并启动。缺少 Python 3.11 时优先用 Windows 的 winget 安装。克隆需要 Git，也可从 GitHub 下载 main 源码 ZIP，完整解压后双击 scripts/install-workbuddy.cmd。

出现 list_accounts OK 表示脚本已通过本地 MCP 实际调用。随后完全退出并重开 WorkBuddy，确认连接器已启用。首次使用仍需要在 Chrome 加载取数桥并登录生意参谋。

以下是手动安装方式。

## 1. 准备工作台

1. 下载并完整解压 [Windows 工作台](https://github.com/jinkaibao0529-web/sycm-cli/releases/tag/v0.4.2)，双击 MarketWorkbench.exe。保持程序打开，确认浏览器可以访问 http://127.0.0.1:8765/ 。
2. 在 Chrome 的扩展管理页启用开发者模式，从解压目录加载 extension/unpacked。登录生意参谋，打开「市场排行 → 商品」或「市场排行 → 店铺」，让榜单加载。首次没有来源时翻一页。
3. 多账号按 Chrome 当前登录识别。换号前先等任务结束，在同一 Chrome 手动换号，再识别对应账号的榜单。

## 2. 下载连接器并安装依赖

安装 Python 3.11 和 Git。在 PowerShell 执行：

```powershell
New-Item -ItemType Directory -Path C:/Tools -Force | Out-Null
git clone https://github.com/jinkaibao0529-web/sycm-cli.git C:/Tools/sycm-cli
Set-Location C:/Tools/sycm-cli
py -3.11 -m venv .mcp-venv
& ./.mcp-venv/Scripts/python.exe -m pip install --requirement requirements-market-mcp.txt
& ./.mcp-venv/Scripts/python.exe -m market_web.mcp_server --check
```

看到 market-workbench MCP ready 即可配置 WorkBuddy。为使用与验收一致的取数桥，请在工作台解压目录中，用仓库的 extension/unpacked 覆盖同名目录里的文件，再到 chrome://extensions 点重新加载。保留原扩展条目，刷新生意参谋榜单即可。若仓库已经下载，进入原目录更新代码，并把下方路径替换成实际路径。

## 3. 在 WorkBuddy 添加

进入「专家 · 技能 · 连接器」→「连接器」→「自定义连接器」→「添加 MCP」。把下方 market-workbench 条目合并进现有 mcpServers，保留已配置的其他连接器。保存并按 WorkBuddy 提示启用。

```json
{
  "mcpServers": {
    "market-workbench": {
      "type": "stdio",
      "command": "C:/Tools/sycm-cli/.mcp-venv/Scripts/python.exe",
      "args": ["C:/Tools/sycm-cli/market_web/mcp_server.py"],
      "env": {
        "PYTHONUTF8": "1",
        "MARKET_MCP_PORT": "8765"
      }
    }
  }
}
```

默认导出到本机 %LOCALAPPDATA%/SycmMarket/exports。可以在 env 中加入 MARKET_MCP_EXPORT_DIR 指定本机导出目录。每次导出生成独立目录，避免同名文件覆盖。调用识别时可等待约两分钟。

## 4. 调用示例

- 「识别当前 Chrome 登录的账号和商品榜，告诉我哪个类目、哪些周期可用。」
- 「用刚识别的商品榜开始采集 2026 年 11 月的数据，先告诉我任务 ID。」
- 「查上次 1 月茶商品榜的断点。从原任务继续，完成后导出 Excel。」
- 「读取指定任务的前 20 条商品数据。」

新采集由 start_collection 提交，查看进度用 task_progress。先用 list_tasks 找原任务，再把该任务 ID 传给 resume_collection。续采沿用原账号、浏览器、日期和类目。若平台要求人机验证，请在原 Chrome 手动完成，再续采。已完成任务可用 export_excel 直接导出；停止但已有数据的任务可导出部分结果。

工具还包括 list_accounts、identify_rankings、ranking_periods 和 read_results。若 WorkBuddy 显示工具未连接，核对 Python 和脚本的实际路径；若工具提示工作台未连接，先在同一台电脑启动 MarketWorkbench.exe。

## 验收记录

通过本地 MCP 客户端调用实际工作台。原任务已完成，因此用原数据库副本恢复 2026 年 1 月茶商品榜的第 14 页断点，保留原任务 ID、原账号、类目 124458005 和完整统计日期。真实续采至第 30 页，300 件，前 130 件逐条一致。MCP 导出的 Excel 含 300 个唯一商品 ID，排名 1–300 连续。原数据库没有回退。
