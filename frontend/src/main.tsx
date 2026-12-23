import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AnimatePresence,
  LayoutGroup,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CirclePause,
  CircleX,
  Clock3,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FolderOpen,
  History,
  Link2,
  ListFilter,
  LoaderCircle,
  Monitor,
  PackageSearch,
  Play,
  Plug,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Table2,
  X,
  ChartNoAxesCombined,
  Copy,
  MousePointer2,
} from "lucide-react";
import {
  api,
  initSession,
  activeTask,
  statusLabel,
  dateLabel,
  categoryLabel,
  type Account,
  type Connection,
  type Item,
  type Profile,
  type Task,
  type PeriodChoice,
  periodLabels,
  entityOf,
} from "./api";
import { Button } from "./components/ui/button";
import { PeriodPicker } from "./components/period-picker";
import "./styles.css";

type View = "rank" | "history" | "settings";
const initialConnection: Connection = {
  ok: false,
  status: "idle",
  message: "尚未检查浏览器连接",
  profiles: [],
};
const niceTime = (text: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(text));
const safeLink = (value: string | null) =>
  value?.startsWith("https://") ? value : undefined;
const paramLabels: Record<string, string> = {
  cateId: "类目",
  cateName: "类目名称",
  categoryId: "类目",
  dateRange: "统计周期",
  dateType: "周期类型",
  shopType: "店铺类型",
  sellerType: "店铺类型",
  rankType: "榜单类型",
  priceRange: "价格带",
  price: "价格带",
  keyword: "商品关键词",
  pageSize: "每页条数",
  device: "终端",
  orderBy: "排序指标",
};

function App() {
  const taskStatusRef = useRef<HTMLElement | null>(null);
  const [jumpToTask, setJumpToTask] = useState<string | null>(null);
  const [view, setView] = useState<View>("rank");
  const [connection, setConnection] = useState<Connection>(initialConnection);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [historyPreviewId, setHistoryPreviewId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState("");
  const [periodChoice, setPeriodChoice] = useState<PeriodChoice | null>(null);
  const [loadedItems, setItems] = useState<Item[]>([]);
  const [itemsTaskId, setItemsTaskId] = useState<string | null>(null);
  const [loadedItemTotal, setItemTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(
    null,
  );
  const [setupOpen, setSetupOpen] = useState(false);
  const [extensionPath, setExtensionPath] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [entity, setEntity] = useState<"item" | "shop">("item");
  const [categoryId, setCategoryId] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountChoice, setAccountChoice] = useState("");
  const [historyAccount, setHistoryAccount] = useState("*");
  const [accountTasks, setAccountTasks] = useState<Task[]>([]);
  const visibleTasks = historyAccount === "*" ? tasks : historyAccount === "legacy" ? tasks.filter(t=>!t.profile.account_id) : accountTasks;
  const workspaceAccount = connection.selected_account_id || connection.account_id;
  const lastWorkspaceAccount = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!workspaceAccount || workspaceAccount === lastWorkspaceAccount.current) return;
    lastWorkspaceAccount.current = workspaceAccount;
    setCategoryId(""); setProfileId(""); setPeriodChoice(null); setSelectedId(null); setHistoryPreviewId(null); setQuery(""); setPage(1);
    if(workspaceAccount)setHistoryAccount(workspaceAccount);
  }, [workspaceAccount]);
  const rankTasks = tasks.filter(t => entityOf(t.profile) === entity && (!workspaceAccount || t.profile.account_id === workspaceAccount));
  const selected = connection.status === "checking" ? null :
    (historyPreviewId ? tasks.find(t => t.id === historyPreviewId) : undefined) ??
    rankTasks.find(t => t.id === selectedId) ?? rankTasks[0] ?? null;
  const previewId = selected?.id ?? null;
  const items = previewId && itemsTaskId === previewId ? loadedItems : [];
  const itemTotal = previewId && itemsTaskId === previewId ? loadedItemTotal : 0;
  const canResumeHere = (task: Task) => !connection.account_id || task.profile.account_id === connection.account_id;
  const running = tasks.find((t) => activeTask(t));
  const sources = connection.profiles.filter(p => entityOf(p) === entity);
  const profile = sources.find((p) => p.id === profileId) || sources[0];
  const invalidCategory = !!categoryId && !connection.categories?.some(c => c.id === categoryId);
  const previewShop = (selected ? entityOf(selected.profile) : entity) === "shop";
  const reduced = useReducedMotion();
  const fade = {
    initial: { opacity: 0, y: reduced ? 0 : 6 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: reduced ? 0 : -4 },
    transition: { duration: reduced ? 0.01 : 0.2 },
  };
  const notify = (text: string, error = false) => setToast({ text, error });

  const refresh = useCallback(async () => {
    const [c, t, a, scoped] = await Promise.all([
      api<Connection>("/connection"),
      api<{ tasks: Task[] }>("/tasks"),
      api<{ accounts?: Account[] }>("/accounts"),
      historyAccount !== "*" && historyAccount !== "legacy" ? api<{tasks:Task[]}>(`/tasks?account_id=${encodeURIComponent(historyAccount)}`) : Promise.resolve({tasks:[]}),
    ]);
    setConnection(c);
    setAccounts(a.accounts || []);
    setAccountTasks(scoped.tasks);
    setTasks(t.tasks);
    setProfileId((previous) =>
      c.profiles.some((p) => p.id === previous)
        ? previous
        : c.profiles[0]?.id || "",
    );
  }, [historyAccount]);
  useEffect(() => {
    let mounted = true;
    initSession()
      .then(() =>
        Promise.all([
          refresh(),
          api<{ extension_path: string }>("/setup").then((s) => {
            if (mounted) setExtensionPath(s.extension_path);
          }),
        ]),
      )
      .catch((e) => notify(e.message, true))
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [refresh]);
  useEffect(() => {
    if (loading) return;
    const timer = setInterval(() => refresh().catch(() => {}), 2000);
    return () => clearInterval(timer);
  }, [loading, refresh]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!previewId) {
      setItems([]);
      setItemTotal(0);
      setItemsTaskId(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        api<{ items: Item[]; total: number }>(
          `/tasks/${previewId}/items?page=${page}&q=${encodeURIComponent(query)}`,
        )
          .then((data) => {
            if (!controller.signal.aborted) {
              setItems(data.items);
              setItemTotal(data.total);
              setItemsTaskId(previewId);
            }
          })
          .catch((e) => {
            if (!controller.signal.aborted) notify(e.message, true);
          });
      },
      query ? 200 : 0,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [previewId, page, query, selected?.count, selected?.status]);

  async function checkConnection(expectedAccount = accountChoice) {
    setHistoryPreviewId(null);
    setBusy(true);
    try {
      setConnection(await api<Connection>("/connection/check", "POST", {discover_entity: entity, ...(expectedAccount ? {account_id:expectedAccount} : {})}));
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  async function chooseBrowser(instance: string) {
    setBusy(true);
    try {
      setConnection(await api<Connection>("/connection/check", "POST", { browser_instance: instance }));
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  async function resetRankings() {
    if (!connection.account_id) return;
    setBusy(true);
    try {
      setConnection(await api<Connection>("/connection/check", "POST", { reset: true, account_id: connection.account_id }));
      setCategoryId("");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  async function start() {
    if (!profile || !periodChoice) return;
    setBusy(true);
    try {
      const task = await api<Task>("/tasks", "POST", {
        profile_id: profile.id,
        ...periodChoice,
        ...(categoryId ? { category_id: categoryId } : {}),
      });
      setTasks((p) => [task, ...p]);
      setSelectedId(task.id);
      setHistoryPreviewId(null);
      setPage(1);
      setQuery("");
      notify("已开始采集 请保持市场榜单标签页打开");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (!running) return;
    try {
      await api(`/tasks/${running.id}/cancel`, "POST");
      await refresh();
    } catch (e) {
      notify((e as Error).message, true);
    }
  }
  const attachTaskStatus = useCallback((node: HTMLElement | null) => {
    taskStatusRef.current = node;
    if (!node || !jumpToTask || node.dataset.taskId !== jumpToTask) return;
    requestAnimationFrame(() => {
      if (taskStatusRef.current !== node) return;
      node.scrollIntoView({ block: "start" });
      node.focus({ preventScroll: true });
      setJumpToTask(null);
    });
  }, [jumpToTask]);

  async function resumeTask(task: Task) {
    if (!canResumeHere(task)) {
      notify("请在 Chrome 登录原采集账号并重新识别后续采", true);
      return;
    }
    openTask(task, true);
    setBusy(true);
    try {
      const queued = await api<Task>(`/tasks/${task.id}/resume`, "POST");
      setTasks(previous => previous.map(item => item.id === queued.id ? queued : item));
      notify(`准备从第 ${task.pages + 1} 页继续采集`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  function openTask(task: Task, jump = false) {
    if (jump) setJumpToTask(task.id);
    setEntity(entityOf(task.profile));
    setSelectedId(task.id);
    setHistoryPreviewId(task.id);
    setPage(1);
    setQuery("");
    setView("rank");
  }
  async function copyPath() {
    try {
      await navigator.clipboard.writeText(extensionPath);
      notify("扩展目录已复制");
    } catch {
      notify("请手动复制下方扩展路径", true);
    }
  }
  function download(task: Task) {
    window.location.assign(`/api/tasks/${task.id}/export`);
    notify(
      task.status === "completed"
        ? "正在导出 Excel"
        : "正在导出已完成部分 文件会注明任务未完成",
    );
  }
  const checking = connection.status === "checking";
  const connected = connection.ok;

  const SetupContent = () => (
    <div className="setup-content">
      <div className="setup-intro">
        <Plug size={24} />
        <div>
          <h3>连接你已登录的浏览器</h3>
          <p>扩展在生意参谋页面内读取数据 结果只保存在这台电脑</p>
        </div>
      </div>
      <ol className="setup-steps">
        <li>
          <strong>加载取数桥扩展</strong>
          <p>
            在 Chrome 打开 <code>chrome://extensions</code> 开启开发者模式
            选择加载已解压的扩展程序
          </p>
          <div className="path-box">
            <code>{extensionPath || "正在读取扩展目录"}</code>
            <Button
              variant="ghost"
              size="icon"
              onClick={copyPath}
              aria-label="复制扩展路径"
            >
              <Copy size={16} />
            </Button>
          </div>
          <p>选择直接包含 manifest.json 的文件夹 不要进入 icons 子文件夹</p>
        </li>
        <li>
          <strong>打开市场商品榜</strong>
          <p>登录生意参谋 进入市场排行的商品页 设置类目 日期 榜单和价格带</p>
          <a
            href="https://sycm.taobao.com/"
            target="_blank"
            rel="noreferrer"
            className="inline-link"
          >
            打开生意参谋
            <ArrowUpRight size={14} />
          </a>
        </li>
        <li>
          <strong>刷新页面并翻页一次</strong>
          <p>让扩展识别当前筛选条件和分页请求 然后回到这里点击识别榜单</p>
        </li>
      </ol>
      <div className="setup-footer">
        <span>
          <ShieldCheck size={15} />
          不需要 Agent 或模型密钥
        </span>
        <Button
          onClick={() => {
            setSetupOpen(false);
            checkConnection();
          }}
          disabled={checking || !!running}
        >
          <RefreshCw size={15} />
          识别榜单
        </Button>
      </div>
    </div>
  );

  return (
    <MotionConfig
      reducedMotion="user"
      transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
    >
      <LayoutGroup>
        <div className="app-shell">
          <aside className="sidebar">
            <a
              className="brand"
              href="#"
              onClick={(e) => {
                e.preventDefault();
                setHistoryPreviewId(null);
                setView("rank");
              }}
            >
              <span className="brand-symbol">
                <ChartNoAxesCombined size={22} />
              </span>
              <span>
                市场观察<span className="brand-sub">本地数据工作台</span>
              </span>
            </a>
            <nav aria-label="主要导航">
              {(
                [
                  { id: "rank", icon: Table2, label: "市场榜单" },
                  { id: "history", icon: History, label: "采集记录" },
                  { id: "settings", icon: Settings2, label: "连接与设置" },
                ] as const
              ).map((n) => (
                <button
                  key={n.id}
                  onClick={() => {
                    if (n.id === "rank") setHistoryPreviewId(null);
                    setView(n.id);
                  }}
                  className={`nav-item ${view === n.id ? "selected" : ""}`}
                  aria-label={n.label}
                  aria-current={view === n.id ? "page" : undefined}
                >
                  {view === n.id && (
                    <motion.span
                      layoutId="nav-highlight"
                      className="nav-highlight"
                    />
                  )}
                  <n.icon size={18} />
                  <span>{n.label}</span>
                  {n.id === "history" && tasks.length > 0 && (
                    <span className="nav-count">{tasks.length}</span>
                  )}
                </button>
              ))}
            </nav>
            <div className="sidebar-bottom">
              <div className="local-note">
                <Monitor size={17} />
                <div>
                  本机运行<span>数据保存在你的电脑</span>
                </div>
              </div>
              <button className="help-link" onClick={() => setSetupOpen(true)}>
                <CircleHelp size={16} />
                使用指南
                <ArrowUpRight size={14} />
              </button>
              <div className="version">
                基于 sycm-cli<span>v0.4.8</span>
              </div>
            </div>
          </aside>
          <div className="workspace">
            <header className="topbar">
              <div className="breadcrumb">
                工作台
                <ChevronRight size={14} />
                <span>
                  {view === "rank"
                    ? "市场榜单"
                    : view === "history"
                      ? "采集记录"
                      : "连接与设置"}
                </span>
              </div>
              <div className="topbar-right">
                <span className="local-badge">
                  <ShieldCheck size={14} />
                  仅本地访问
                </span>
                <span className="topbar-divider" />
                <button
                  className="topbar-help"
                  onClick={() => setSetupOpen(true)}
                  aria-label="打开使用指南"
                >
                  <CircleHelp size={18} />
                </button>
              </div>
            </header>
            <main>
              <AnimatePresence mode="wait" initial={false}>
                {view === "rank" ? (
                  <motion.div key="rank" {...fade}>
                    <div className="page-heading">
                      <div>
                        <h1>{entity === "shop" ? "市场店铺榜" : "市场商品榜"}</h1>
                        <p>看清榜单变化 把有价值的数据留在本地</p>
                      </div>
                      <Button
                        variant="outline"
                        disabled={!selected?.count || activeTask(selected)}
                        onClick={() => selected && download(selected)}
                      >
                        <ArrowDownToLine size={16} />
                        导出 Excel
                      </Button>
                    </div>
                    <motion.section
                      layout
                      className={`connection-strip ${connected ? "is-connected" : ""}`}
                      aria-label="浏览器连接状态"
                    >
                      <div className="connection-icon">
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.span
                            key={
                              checking
                                ? "checking"
                                : connected
                                  ? "connected"
                                  : "idle"
                            }
                            className="connection-icon-stage"
                            initial={{ opacity: 0, scale: reduced ? 1 : 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: reduced ? 1 : 0.95 }}
                            transition={{ duration: reduced ? 0 : 0.12 }}
                          >
                            {checking ? (
                              <LoaderCircle size={19} className="spin" />
                            ) : connected ? (
                              <Link2 size={19} />
                            ) : (
                              <Plug size={19} />
                            )}
                          </motion.span>
                        </AnimatePresence>
                      </div>
                      <div className="connection-copy">
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.div
                            key={connection.status}
                            className="connection-copy-stage"
                            initial={{ opacity: 0, y: reduced ? 0 : 3 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: reduced ? 0 : -3 }}
                            transition={{ duration: reduced ? 0 : 0.12 }}
                          >
                            <strong>
                              {checking
                                ? "正在连接浏览器"
                                : connection.status === "ready"
                                  ? profile
                                    ? "市场榜单已就绪"
                                    : entity === "shop" ? "尚未识别店铺榜" : "尚未识别商品榜"
                                  : connected
                                    ? "浏览器已连接"
                                    : "连接生意参谋 开始读取榜单"}
                            </strong>
                            <span>
                              {connection.status === "idle"
                                ? "使用你在 Chrome 中的登录状态 无需提供账号密码"
                                : checking
                                  ? "如果原榜单已显示列表 请保持标签页不刷新 可翻到未访问的一页 工作台会继续识别"
                                  : connected && !profile && (connection.status === "ready" || !connection.message?.trim())
                                    ? `当前账号尚未识别${entity === "shop" ? "店铺榜" : "商品榜"} 请在生意参谋打开对应榜单并识别`
                                    : connection.message}
                            </span>
                          </motion.div>
                        </AnimatePresence>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSetupOpen(true)}
                      >
                        连接指南
                        <ArrowUpRight size={14} />
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => checkConnection()}
                        disabled={checking || busy || !!running}
                      >
                        <RefreshCw
                          size={14}
                          className={checking ? "spin" : ""}
                        />
                        {checking ? "识别中" : "识别榜单"}
                      </Button>
                      {connected && connection.account_id && (!accountChoice || accountChoice === connection.account_id) && (
                        <Button variant="outline" size="sm" onClick={resetRankings} disabled={checking || busy || !!running}>
                          重置榜单识别
                        </Button>
                      )}
                    </motion.section>
                    <AnimatePresence initial={false}>
                      {!!connection.browsers?.length && (
                        <motion.section layout className="source-panel browser-picker" {...fade} key="browser-picker" aria-label="选择固定浏览器">
                          <h2><Monitor size={17} />选择固定浏览器</h2>
                          <p>选择已登录目标账号的 Chrome 个人资料 之后识别和采集固定使用它</p>
                          <div className="browser-options">
                            {connection.browsers.map(browser => (
                              <Button key={browser.id} variant="outline" disabled={checking || busy || !!running}
                                onClick={() => chooseBrowser(browser.id)}>
                                <Monitor size={16} />{browser.label}
                              </Button>
                            ))}
                          </div>
                        </motion.section>
                      )}
                    </AnimatePresence>
                    <motion.section
                      layout
                      className="source-panel"
                      aria-label="采集条件"
                    >
                      <div className="section-line">
                        <h2>
                          <SlidersHorizontal size={17} />
                          采集条件
                        </h2>
                        <button
                          className="text-button"
                          onClick={() => setShowDetails((p) => !p)}
                          aria-expanded={showDetails}
                        >
                          {showDetails ? "收起高级筛选" : "高级筛选"}
                          <ChevronDown
                            size={14}
                            className={showDetails ? "rotate" : ""}
                          />
                        </button>
                      </div>
                      <div className="entity-tabs" role="group" aria-label="榜单类型">
                        {(["item", "shop"] as const).map(kind => (
                          <Button key={kind} variant={entity === kind ? "default" : "ghost"} aria-pressed={entity === kind}
                            onClick={() => { setEntity(kind); setProfileId(""); setCategoryId(""); setHistoryPreviewId(null); setSelectedId(null); setPage(1); setQuery(""); }}>
                            {kind === "shop" ? "店铺榜" : "商品榜"}
                          </Button>
                        ))}
                      </div>
                      <motion.div className="account-control field" layout {...fade}>
                        <label htmlFor="market-account">采集账号</label>
                        <div className="select-wrap"><select id="market-account" aria-label="采集账号" value={accountChoice} disabled={checking || busy || !!running}
                          onChange={e => {setAccountChoice(e.target.value);setCategoryId("");setSelectedId(null);void checkConnection(e.target.value);}}>
                          <option value="">识别 Chrome 当前登录账号</option>
                          {accounts.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
                        </select><ChevronDown size={14}/></div>
                        {running ? (
                          <small role="status">
                            {entityOf(running.profile) === "shop" ? "店铺榜" : "商品榜"} · {categoryLabel(running.profile)} · {dateLabel(running.profile)} · {statusLabel[running.status]}
                            {" · 任务结束后可切换账号"}{" "}
                            <button type="button" className="text-button" onClick={() => openTask(running, true)}>查看当前任务</button>
                          </small>
                        ) : (
                          <small>当前已识别 {connection.account_label || "尚未识别"}{checking ? " · 识别结束后可选择账号" : " · 换店铺时先在 Chrome 登录目标账号 再识别榜单"}</small>
                        )}
                      </motion.div>
                      <PeriodPicker
                        profile={profile}
                        disabled={checking || busy}
                        onChange={setPeriodChoice}
                      />
                      <div className="category-control field">
                        <label htmlFor="market-category">采集类目</label>
                        <div className="select-wrap">
                          <select id="market-category" aria-label="类目" value={categoryId} disabled={checking || busy || !profile}
                            onChange={e => setCategoryId(e.target.value)}>
                            {invalidCategory && <option value={categoryId} disabled>类目已失效 请重新选择</option>}
                            <option value="">跟随生意参谋 {profile ? categoryLabel(profile) : ""}</option>
                            {connection.categories?.map(c => <option key={c.id} value={c.id}>{c.label || c.name}</option>)}
                          </select><ChevronDown size={14} />
                        </div>
                        <small role={invalidCategory ? "alert" : undefined}>{invalidCategory ? "旧类目选项已失效 请重新识别并选择类目" : "用于新建采集 断点续采使用原任务保存的类目和日期"}</small>
                      </div>
                      <div className="filter-grid">
                        <div className="field">
                          <span>本次采集类目</span>
                          <div className="field-value">
                            {invalidCategory ? "请重新选择" : categoryId
                              ? connection.categories?.find(c => c.id === categoryId)?.name
                              : profile ? categoryLabel(profile) : "尚未识别"}
                          </div>
                        </div>
                        <div className="field">
                          <span>统计周期</span>
                          <div className="field-value">
                            {periodChoice
                              ? `${periodLabels[periodChoice.period_mode]} ${periodChoice.anchor_date || "最新统计窗口"}`
                              : profile
                                ? dateLabel(profile)
                                : "尚未识别"}
                          </div>
                        </div>
                        <div className="field">
                          <span>采集范围</span>
                          <div className="field-value">
                            <Check size={14} />
                            当前筛选全部可访问页
                          </div>
                        </div>
                        <Button
                          onClick={start}
                          disabled={
                            !profile ||
                            !periodChoice ||
                            invalidCategory ||
                            checking ||
                            busy ||
                            !!running
                          }
                        >
                          {busy ? (
                            <LoaderCircle size={15} className="spin" />
                          ) : (
                            <Play size={15} />
                          )}
                          开始采集
                        </Button>
                      </div>
                      <div className="sync-note">
                        <Link2 size={13} />
                        <span>
                          类目和时间可在本地选择 其他榜单条件来自生意参谋
                          未识别的入口需在原页面打开一次
                        </span>
                      </div>
                      <AnimatePresence initial={false}>
                        {showDetails && (
                          <motion.div
                            className="source-details"
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                          >
                            <div>
                              {profile ? (
                                <>
                                  <label className="field source-field">
                                    <span>沿用的生意参谋筛选</span>
                                    <div className="select-wrap">
                                      <select
                                        aria-label="榜单来源"
                                        value={profile?.id || ""}
                                        disabled={
                                          !sources.length || !!running
                                        }
                                        onChange={(e) => setProfileId(e.target.value)}
                                      >
                                        {!sources.length && (
                                          <option value="">{entity === "shop" ? "请先识别市场店铺榜" : "等待识别市场商品榜"}</option>
                                        )}
                                        {sources.map((p, i) => (
                                          <option key={p.id} value={p.id}>
                                            原页类目 {categoryLabel(p)} ·{" "}
                                            {p.params.rankType === "gmv"
                                              ? "交易总量榜"
                                              : p.params.rankType ? `榜单类型 ${p.params.rankType}` : "已识别榜单"}
                                            {p.params.keyWord ? ` · 关键词 ${p.params.keyWord}` : ""}
                                            {p.params.sellerType && p.params.sellerType !== "-1" ? ` · 店铺类型 ${p.params.sellerType}` : ""}
                                            {p.params.priceSeg ? ` · 价格带 ${p.params.priceSeg}` : ""}
                                            {sources.length > 1 ? ` · 来源 ${i + 1}` : ""}
                                          </option>
                                        ))}
                                      </select>
                                      <ChevronDown size={14} />
                                    </div>
                                  </label>
                                  <p>切换这里可以沿用另一组榜单筛选 手动选择的采集类目仍然有效</p>
                                  <p>
                                    当前数据来源{" "}
                                    <span>{profile.source_page}</span>
                                  </p>
                                  <div className="param-list">
                                    {Object.entries(profile.params)
                                      .filter(
                                        ([k]) =>
                                          paramLabels[k] &&
                                          !["dateRange", "dateType"].includes(
                                            k,
                                          ),
                                      )
                                      .map(([k, v]) => (
                                        <span key={k}>
                                          {paramLabels[k]} <b>{v}</b>
                                        </span>
                                      ))}
                                  </div>
                                  <p>
                                    识别时间 {niceTime(profile.captured_at)} ·{" "}
                                    {profile.page_key
                                      ? "已识别分页参数"
                                      : "分页待验证"}{" "}
                                    · 首批 {profile.sample_count} {entity === "shop" ? "家店铺" : "件商品"}
                                  </p>
                                </>
                              ) : (
                                <p>
                                  连接后显示原页面的真实筛选条件
                                  不会自动填充示例数据
                                </p>
                              )}
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </motion.section>
                    <AnimatePresence initial={false}>
                      {selected && (
                        <motion.section
                          layout
                          {...fade}
                          ref={attachTaskStatus}
                          data-task-id={selected.id}
                          tabIndex={-1}
                          className={`task-strip ${selected.status === "failed" ? "task-error" : ""}`}
                          aria-live="polite"
                        >
                          <span
                            className={`task-symbol ${activeTask(selected) ? "is-active" : ""}`}
                          >
                            {activeTask(selected) ? (
                              <LoaderCircle size={19} className="spin" />
                            ) : selected.status === "completed" ? (
                              <CheckCheck size={19} />
                            ) : (
                              <CirclePause size={19} />
                            )}
                          </span>
                          <div className="task-info">
                            <div>
                              <strong>
                                {statusLabel[selected.status] ||
                                  selected.status}
                              </strong>
                              <span>
                                {selected.count} {previewShop ? "家店铺" : "件商品"}
                                <span className="dot-divider">·</span>
                                {selected.pages} 页
                              </span>
                            </div>
                            <p>{selected.message}</p>
                            <p>{selected.profile.account_label || "原采集账号"} · {categoryLabel(selected.profile)} · {dateLabel(selected.profile)}</p>
                          </div>
                          {activeTask(selected) ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={cancel}
                              disabled={selected.status === "cancelling"}
                            >
                              <Square size={12} />
                              停止采集
                            </Button>
                          ) : (
                            <span className="task-time">
                              {niceTime(selected.updated_at)}
                            </span>
                          )}
                          {selected.can_resume && canResumeHere(selected) && (
                            <div className="resume-actions">
                              <a href={selected.profile.source_page?.startsWith("https://sycm.taobao.com/") ? selected.profile.source_page : "https://sycm.taobao.com/"} target="_blank" rel="noopener noreferrer">
                                <ExternalLink size={14} />打开原榜单验证
                              </a>
                              <small>继续使用上面显示的原任务条件。平台要求验证时，请先在原 Chrome 完成。</small>
                              <Button size="sm" disabled={busy || checking || !!running} onClick={() => resumeTask(selected)}>
                                <Play size={14} />从第 {selected.pages + 1} 页继续
                              </Button>
                            </div>
                          )}
                          {selected.can_resume && !canResumeHere(selected) && (
                            <p className="resume-actions">此断点属于原采集账号。切回原账号并重新识别后可继续。</p>
                          )}
                          {activeTask(selected) && (
                            <div className="task-progress">
                              <motion.div
                                initial={{ width: "3%" }}
                                animate={{
                                  width: selected.total
                                    ? `${Math.min(98, Math.max(3, (selected.count / selected.total) * 100))}%`
                                    : "25%",
                                }}
                              />
                            </div>
                          )}
                        </motion.section>
                      )}
                    </AnimatePresence>
                    <section className="results-panel">
                      <div className="results-heading">
                        <div>
                          <h2>
                            {previewShop ? "店铺明细" : "商品明细"}
                            {selected && (
                              <span className="number-badge">
                                {selected.count}
                              </span>
                            )}
                          </h2>
                          <p>
                            {selected
                              ? `${selected.profile.account_label ? selected.profile.account_label + " · " : ""}${categoryLabel(selected.profile)} · ${dateLabel(selected.profile)} · ${niceTime(selected.created_at)} 采集 · ${selected.profile.period?.kind || "区间数据保留平台原文"}`
                              : "连接后读取真实榜单 支持预览和 Excel 导出"}
                          </p>
                        </div>
                        <label className="search-field">
                          <Search size={15} />
                          <input
                            aria-label={previewShop ? "搜索已采集店铺" : "搜索已采集商品"}
                            placeholder={previewShop ? "搜索店铺名称或ID" : "搜索商品或店铺"}
                            value={query}
                            disabled={!selected?.count}
                            onChange={(e) => {
                              setQuery(e.target.value);
                              setPage(1);
                            }}
                          />
                          {query && (
                            <button
                              aria-label="清空搜索"
                              onClick={() => setQuery("")}
                            >
                              <X size={13} />
                            </button>
                          )}
                        </label>
                      </div>
                      <div className="table-scroll">
                        <table>
                          <thead>
                            <tr>
                              <th className="rank-col">排名</th>
                              <th className="product-col">{previewShop ? "店铺" : "商品"}</th>
                              <th>{previewShop ? "店铺类型" : "店铺"}</th>
                              <th>{previewShop ? "销售商品数" : "商品关键词"}</th>
                              <th className="number-col">
                                支付买家数
                                <CircleHelp
                                  size={12}
                                  aria-label="保留平台返回的区间数值"
                                />
                              </th>
                              <th className="number-col">访客数</th>
                              <th className="link-col">
                                <span className="sr-only">查看商品</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            <AnimatePresence initial={false}>
                              {items.map((item, i) => (
                                <motion.tr
                                  layout="position"
                                  key={`${selectedId}:${item.item_id || item.shop_id || item.shop_url || item.product_url || i}`}
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0, y: reduced ? 0 : -3 }}
                                  transition={{ duration: reduced ? 0 : 0.16 }}
                                >
                                  <td>
                                    <span
                                      className={`rank-value ${Number(item.rank) <= 3 ? "top-rank" : ""}`}
                                    >
                                      {item.rank || "—"}
                                    </span>
                                    <small className="rank-change">
                                      {item.rank_change || ""}
                                    </small>
                                  </td>
                                  <td>
                                    <div className="product-cell">
                                      {safeLink(item.image_url) ? (
                                        <img
                                          src={item.image_url!}
                                          alt=""
                                          loading="lazy"
                                          referrerPolicy="no-referrer"
                                          onError={(e) => {
                                            e.currentTarget.style.visibility =
                                              "hidden";
                                          }}
                                        />
                                      ) : (
                                        <span className="product-placeholder">
                                          <PackageSearch size={20} />
                                        </span>
                                      )}
                                      <div>
                                        <span
                                          className="product-title"
                                          title={(previewShop ? item.shop_name : item.title) || undefined}
                                        >
                                          {previewShop ? (safeLink(item.shop_url) ? <a href={item.shop_url!} target="_blank" rel="noreferrer">{item.shop_name || "店铺名称未返回"}</a> : item.shop_name || "店铺名称未返回") : item.title || "商品名称未返回"}
                                        </span>
                                        <small>
                                          {previewShop ? (item.shop_id ? `店铺 ID ${item.shop_id}` : item.seller_id ? `卖家 ID ${item.seller_id}` : "店铺标识未返回") : item.item_id || "商品 ID 未返回"}
                                        </small>
                                      </div>
                                    </div>
                                  </td>
                                  <td>
                                    <span className="shop-name">
                                      {previewShop ? item.shop_type || "—" : item.shop_name || "—"}
                                    </span>
                                    <small className="shop-type">
                                      {previewShop ? "" : item.shop_type || ""}
                                    </small>
                                  </td>
                                  <td>
                                    <span className="keywords">
                                      {(previewShop ? item.sale_items : item.keywords) || "—"}
                                    </span>
                                  </td>
                                  <td className="number-cell">
                                    {item.pay_buyers || "—"}
                                  </td>
                                  <td className="number-cell">
                                    {item.visitors || "—"}
                                  </td>
                                  <td>
                                    {safeLink(previewShop ? item.shop_url : item.product_url) && (
                                      <a
                                        href={(previewShop ? item.shop_url : item.product_url)!}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="row-link"
                                        aria-label={previewShop ? `查看店铺 ${item.shop_name || item.shop_id}` : `查看商品 ${item.title || item.item_id}`}
                                      >
                                        <ArrowUpRight size={16} />
                                      </a>
                                    )}
                                  </td>
                                </motion.tr>
                              ))}
                            </AnimatePresence>
                          </tbody>
                        </table>
                      </div>
                      <AnimatePresence mode="wait" initial={false}>
                        {!items.length && (
                          <motion.div
                            key={
                              loading
                                ? "loading"
                                : selected?.count
                                  ? "no-match"
                                  : "empty"
                            }
                            {...fade}
                            className="empty-state"
                          >
                            {loading ? (
                              <>
                                <LoaderCircle size={30} className="spin" />
                                <h3>正在读取本地工作台</h3>
                              </>
                            ) : selected?.count ? (
                              <>
                                <Search size={30} />
                                <h3>{previewShop ? "没有匹配的店铺" : "没有匹配的商品"}</h3>
                                <p>试试其他商品名称或店铺关键词</p>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setQuery("")}
                                >
                                  清空搜索
                                </Button>
                              </>
                            ) : (
                              <>
                                <div className="empty-visual">
                                  <span className="empty-line line-one" />
                                  <span className="empty-line line-two" />
                                  <span className="empty-icon">
                                    <PackageSearch size={30} />
                                  </span>
                                  <span className="empty-line line-three" />
                                </div>
                                <h3>
                                  {activeTask(selected)
                                    ? (previewShop ? "正在读取第一批店铺" : "正在读取第一批商品")
                                    : selected?.status === "completed"
                                      ? (previewShop ? "该周期未返回店铺数据" : "该周期未返回商品数据")
                                      : "你的下一份市场榜单 从这里开始"}
                                </h3>
                                <p>
                                  {activeTask(selected)
                                    ? "取数桥正在连接浏览器 数据返回后会出现在这里"
                                    : selected?.status === "completed"
                                      ? "可以切换其他日期或时间入口重新采集"
                                      : "先连接生意参谋 识别当前榜单 再一键采集全部页"}
                                </p>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setSetupOpen(true)}
                                >
                                  <BookOpen size={15} />
                                  查看连接步骤
                                  <ArrowRight size={14} />
                                </Button>
                              </>
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                      <div className="table-footer">
                        <span>
                          <Database size={13} />
                          {selected
                            ? `已存 ${selected.count} ${previewShop ? "家店铺" : "件商品"}`
                            : "暂无采集数据"}
                          <span className="dot-divider">·</span>仅保存在本机
                        </span>
                        <div className="pagination">
                          <span>
                            {itemTotal
                              ? `${(page - 1) * 20 + 1}–${Math.min(page * 20, itemTotal)} / ${itemTotal}`
                              : "0 条"}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="上一页"
                            disabled={page <= 1}
                            onClick={() => setPage((p) => p - 1)}
                          >
                            <ChevronRight className="flip" size={16} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="下一页"
                            disabled={page * 20 >= itemTotal}
                            onClick={() => setPage((p) => p + 1)}
                          >
                            <ChevronRight size={16} />
                          </Button>
                        </div>
                      </div>
                    </section>
                    <footer className="page-footer">
                      <ShieldCheck size={13} />
                      <span>原始区间如实保留 缺失字段留空 不推算精确销量</span>
                      <span className="footer-end">
                        数据来自你有权限访问的生意参谋页面
                      </span>
                    </footer>
                  </motion.div>
                ) : view === "history" ? (
                  <motion.div key="history" {...fade}>
                    <div className="page-heading">
                      <div>
                        <h1>采集记录</h1>
                        <p>每一次采集都有迹可循 随时预览或再次导出</p>
                      </div>
                      <Button variant="outline" onClick={() => setView("rank")}>
                        <Table2 size={16} />
                        返回榜单
                      </Button>
                    </div>
                    <label className="field account-history-filter"><span>记录所属账号</span><div className="select-wrap"><select aria-label="记录所属账号" value={historyAccount} onChange={e=>setHistoryAccount(e.target.value)}>
                      <option value="*">全部账号</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}<option value="legacy">归属未识别的旧任务</option>
                    </select><ChevronDown size={14}/></div></label>
                    <section className="history-panel">
                      <div className="history-summary">
                        <History size={17} />
                        <strong>最近的采集</strong>
                        <span>{visibleTasks.length} 个任务</span>
                      </div>
                      {visibleTasks.length ? (
                        visibleTasks.map((task) => (
                          <motion.div
                            layout
                            key={task.id}
                            className="history-row"
                          >
                            <span
                              className={`history-symbol ${task.status === "completed" ? "done" : ""}`}
                            >
                              {task.status === "completed" ? (
                                <FileSpreadsheet size={21} />
                              ) : (
                                <Clock3 size={21} />
                              )}
                            </span>
                            <div className="history-copy">
                              <strong>{task.profile.account_label || "旧任务未记录账号名称"} · {entityOf(task.profile) === "shop" ? "店铺榜" : "商品榜"} · {categoryLabel(task.profile)}</strong>
                              <p>
                                {dateLabel(task.profile)}
                                <span className="dot-divider">·</span>
                                {niceTime(task.created_at)}
                              </p>
                            </div>
                            <span
                              className={`status-pill ${task.status === "completed" ? "done" : ""}`}
                            >
                              {statusLabel[task.status]}
                            </span>
                            <span className="history-count">
                              {task.count} {entityOf(task.profile) === "shop" ? "家店铺" : "件商品"}<span>{task.pages} 页</span>
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openTask(task, !!task.can_resume)}
                            >
                              {task.can_resume ? "查看断点" : "预览"}
                              <ArrowRight size={14} />
                            </Button>
                            {task.can_resume && canResumeHere(task) && (
                              <Button className="history-resume" size="sm" disabled={busy || checking || !!running}
                                onClick={() => resumeTask(task)}>
                                <Play size={14} />从第 {task.pages + 1} 页继续
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`导出任务 ${task.id.slice(0, 6)}`}
                              disabled={!task.count || activeTask(task)}
                              onClick={() => download(task)}
                            >
                              <ArrowDownToLine size={15} />
                              导出
                            </Button>
                          </motion.div>
                        ))
                      ) : (
                        <div className="empty-state">
                          <History size={32} />
                          <h3>还没有采集记录</h3>
                          <p>完成第一次榜单采集后 任务会保存在这里</p>
                          <Button onClick={() => setView("rank")}>
                            前往市场榜单
                            <ArrowRight size={15} />
                          </Button>
                        </div>
                      )}
                    </section>
                  </motion.div>
                ) : (
                  <motion.div key="settings" {...fade}>
                    <div className="page-heading">
                      <div>
                        <h1>连接与设置</h1>
                        <p>一次连接 随时在本地读取你有权限访问的数据</p>
                      </div>
                      <span className="local-badge">
                        <Monitor size={15} />
                        Windows 本地版
                      </span>
                    </div>
                    <section className="settings-panel">
                      <div className="browser-settings">
                        <h2>固定取数浏览器</h2>
                        <p>{connection.browser_instance ? `当前插件编号 ${connection.browser_instance}` : "识别成功后自动记住浏览器 多个扩展在线时由你选择"}</p>
                        <Button variant="outline" disabled={checking || busy || !!running} onClick={() => { setView("rank"); chooseBrowser(""); }}>
                          <Monitor size={16} />重新选择浏览器
                        </Button>
                      </div>
                      <SetupContent />
                    </section>
                    <section className="privacy-notes">
                      <ShieldCheck size={20} />
                      <div>
                        <h3>你的数据 留在你的电脑</h3>
                        <p>
                          工具只监听本机地址 不接入云端或模型服务
                          登录和平台验证始终在生意参谋完成
                        </p>
                        <p>
                          同一时间只执行一个采集任务
                          请在采集期间保持原标签页打开 不切换账号
                        </p>
                      </div>
                    </section>
                  </motion.div>
                )}
              </AnimatePresence>
            </main>
          </div>
          <Dialog.Root open={setupOpen} onOpenChange={setSetupOpen}>
            <AnimatePresence>
              {setupOpen && (
                <Dialog.Portal forceMount>
                  <Dialog.Overlay asChild>
                    <motion.div
                      className="dialog-overlay"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                    />
                  </Dialog.Overlay>
                  <Dialog.Content asChild>
                    <motion.div
                      className="dialog-content"
                      initial={{
                        opacity: 0,
                        y: reduced ? 0 : 14,
                        scale: reduced ? 1 : 0.98,
                      }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{
                        opacity: 0,
                        y: reduced ? 0 : 8,
                        scale: reduced ? 1 : 0.99,
                      }}
                    >
                      <div className="dialog-title">
                        <Dialog.Title>连接指南</Dialog.Title>
                        <Dialog.Close asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="关闭连接指南"
                          >
                            <X size={18} />
                          </Button>
                        </Dialog.Close>
                      </div>
                      <Dialog.Description className="sr-only">
                        安装取数桥扩展 登录生意参谋 然后识别市场商品榜
                      </Dialog.Description>
                      <SetupContent />
                    </motion.div>
                  </Dialog.Content>
                </Dialog.Portal>
              )}
            </AnimatePresence>
          </Dialog.Root>
          <AnimatePresence>
            {toast && (
              <motion.div
                role={toast.error ? "alert" : "status"}
                className={`toast ${toast.error ? "toast-error" : ""}`}
                initial={{ opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 5 }}
              >
                {toast.error ? <CircleX size={18} /> : <Check size={18} />}
                <span>{toast.text}</span>
                <button onClick={() => setToast(null)} aria-label="关闭提示">
                  <X size={15} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
