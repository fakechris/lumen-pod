"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth";

interface AdminUser {
  id: string;
  email: string;
  name?: string;
  avatar_url?: string;
  role: string;
  approved: boolean;
  can_edit?: boolean;
  can_delete?: boolean;
  can_publish_private?: boolean;
  created_at: string;
}

interface Invite {
  id: string;
  email: string;
  invited_by: string;
  created_at: string;
  accepted_at?: string;
}

interface SettingEntry {
  value: string;
  overridden: boolean;
  default: string;
}

interface LlmModelInfo {
  id: string;
  name: string;
  nativeApi: string;
  contextLimit: number | null;
  outputLimit: number | null;
  inputPrice: number | null;
  outputPrice: number | null;
  peakMultiplier: number | null;
  goMonthlyAllowance: number | null;
  trainsOnData: boolean;
  limitedRegions: boolean;
  featured: boolean;
}

/** `GET /api/admin/llm/models`: the chat models the saved base URL's OpenCode gateway offers. */
interface LlmModelCatalog {
  gateway: string;
  plan: "go" | "pay-as-you-go";
  baseUrlComplete: boolean;
  models: LlmModelInfo[];
}

interface ApiTokenEntry {
  id: string;
  name: string;
  tokenHint: string;
  createdBy?: string | null;
  createdAt: string;
  lastUsedAt?: string | null;
  useCount: number;
  revokedAt?: string | null;
}

const SETTING_LABELS: Record<string, { label: string; hint: string }> = {
  llm_model: { label: "LLM Model", hint: "模型名，保存后立即生效（下一次生成开始使用），无需重启；OpenCode 网关可在下方枚举后选择" },
  llm_base_url: { label: "LLM Base URL", hint: "Anthropic 兼容 API 地址；留空恢复部署默认" },
};

export default function AdminPage() {
  const { user, loading: authLoading } = useAuth();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [settings, setSettings] = useState<Record<string, SettingEntry>>({});
  const [settingDrafts, setSettingDrafts] = useState<Record<string, string>>({});
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [llmCatalog, setLlmCatalog] = useState<LlmModelCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [pickedModelId, setPickedModelId] = useState("");
  const [tokens, setTokens] = useState<ApiTokenEntry[]>([]);
  const [envTokenCount, setEnvTokenCount] = useState(0);
  const [newTokenName, setNewTokenName] = useState("");
  const [tokenCreating, setTokenCreating] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [usersRes, invitesRes, settingsRes, tokensRes] = await Promise.all([
        fetch("/api/admin/users", { credentials: "include" }),
        fetch("/api/admin/invites", { credentials: "include" }),
        fetch("/api/admin/settings", { credentials: "include" }),
        fetch("/api/admin/tokens", { credentials: "include" }),
      ]);
      if (usersRes.ok) {
        const data = await usersRes.json();
        setUsers(data.users || []);
      }
      if (invitesRes.ok) {
        const data = await invitesRes.json();
        setInvites(data.invites || []);
      }
      if (settingsRes.ok) {
        const data = await settingsRes.json();
        const entries: Record<string, SettingEntry> = data.settings || {};
        setSettings(entries);
        setSettingDrafts(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.value])));
      }
      if (tokensRes.ok) {
        const data = await tokensRes.json();
        setTokens(data.tokens || []);
        setEnvTokenCount(data.envTokenCount || 0);
      }
    } catch (e) {
      console.error("Failed to fetch admin data", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && user?.role === "admin") {
      fetchData();
    }
  }, [authLoading, user, fetchData]);

  const saveSettings = async () => {    setSettingsSaving(true);
    try {
      const changed: Record<string, string> = {};
      for (const [k, draft] of Object.entries(settingDrafts)) {
        if (draft.trim() !== (settings[k]?.value ?? "")) changed[k] = draft.trim();
      }
      if (Object.keys(changed).length === 0) {
        setMessage("设置没有变化");
        return;
      }
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: changed }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      const entries: Record<string, SettingEntry> = data.settings || {};
      setSettings(entries);
      setSettingDrafts(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.value])));
      setMessage("设置已保存，下一次生成立即生效");
    } catch (e: any) {
      setMessage(e.message || "保存失败");
    } finally {
      setSettingsSaving(false);
    }
  };

  // Enumerates the *saved* base URL, so the list only ever reflects what is in effect.
  const loadLlmCatalog = async () => {
    setCatalogLoading(true);
    try {
      const res = await fetch("/api/admin/llm/models", { credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setLlmCatalog(data as LlmModelCatalog);
      setCatalogError(null);
      setPickedModelId(settings.llm_model?.value ?? "");
    } catch (e) {
      setLlmCatalog(null);
      setCatalogError(e instanceof Error ? e.message : "枚举失败");
    } finally {
      setCatalogLoading(false);
    }
  };

  // Picking a model only fills the LLM Model draft; 保存设置 is still what makes it count.
  const pickModel = (id: string) => {
    setPickedModelId(id);
    if (id) setSettingDrafts((prev) => ({ ...prev, llm_model: id }));
  };

  const pickedModel = llmCatalog?.models.find((m) => m.id === pickedModelId) ?? null;
  const baseUrlDirty =
    (settingDrafts.llm_base_url ?? "").trim() !== (settings.llm_base_url?.value ?? "");

  const createToken = async () => {
    if (!newTokenName.trim()) return;
    setTokenCreating(true);
    try {
      const res = await fetch("/api/admin/tokens", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newTokenName.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setIssuedToken(data.token as string);
      setNewTokenName("");
      setMessage(`Token「${data.name}」已签发，明文只显示这一次`);
      fetchData();
    } catch (e: any) {
      setMessage(e.message || "签发失败");
    } finally {
      setTokenCreating(false);
    }
  };

  const revokeToken = async (token: ApiTokenEntry) => {
    if (!confirm(`确定吊销 token「${token.name}」（${token.tokenHint}…）吗？使用它的客户端会立刻失效。`)) return;
    try {
      const res = await fetch(`/api/admin/tokens/${token.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setMessage(`Token「${token.name}」已吊销`);
      fetchData();
    } catch (e: any) {
      setMessage(e.message || "吊销失败");
    }
  };

  const approveUser = async (id: string) => {
    await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved: true }),
    });
    setMessage("User approved");
    fetchData();
  };

  const deleteUser = async (id: string) => {
    if (!confirm("Are you sure you want to remove this user?")) return;
    await fetch(`/api/admin/users/${id}`, {
      method: "DELETE",
      credentials: "include",
    });
    setMessage("User removed");
    fetchData();
  };

  const toggleRole = async (id: string, currentRole: string) => {
    const newRole = currentRole === "admin" ? "member" : "admin";
    await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: newRole }),
    });
    setMessage(`Role changed to ${newRole}`);
    fetchData();
  };

  const togglePermission = async (
    id: string,
    field: "can_edit" | "can_delete" | "can_publish_private",
    currentValue: boolean
  ) => {
    await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: !currentValue }),
    });
    setMessage(`Updated permission ${field}`);
    fetchData();
  };

  const sendInvite = async () => {
    if (!inviteEmail.trim()) return;
    const res = await fetch("/api/admin/invites", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: inviteEmail.trim().toLowerCase() }),
    });
    if (res.ok) {
      setMessage(`Invite sent to ${inviteEmail}`);
      setInviteEmail("");
      fetchData();
    } else {
      const data = await res.json().catch(() => ({}));
      setMessage(`Error: ${data.error || "Failed to send invite"}`);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-zinc-400">
        Loading...
      </div>
    );
  }

  if (!user || user.role !== "admin") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4">
        <p className="text-zinc-500 text-lg">🔒 Admin access required</p>
        <Link href="/" className="text-blue-600 hover:underline">
          ← Back to home
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link href="/" className="text-zinc-400 hover:text-zinc-600 transition-colors">
              ← Back
            </Link>
            <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
              ⚙️ Admin Panel
            </h1>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-8 space-y-8">
        {message && (
          <div className="p-3 rounded-lg bg-green-50 dark:bg-green-950 text-green-700 dark:text-green-400 text-sm border border-green-200 dark:border-green-800">
            {message}
            <button
              onClick={() => setMessage(null)}
              className="ml-3 text-green-500 hover:text-green-700"
            >
              ✕
            </button>
          </div>
        )}

        {/* Settings Section */}
        <section>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            Settings
          </h2>
          <div className="p-4 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-4">
            {Object.entries(SETTING_LABELS).map(([key, meta]) => {
              const entry = settings[key];
              if (!entry) return null;
              const dirty = (settingDrafts[key] ?? "").trim() !== entry.value;
              return (
                <div key={key}>
                  <label className="flex items-center gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    {meta.label}
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                        entry.overridden
                          ? "bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-400"
                          : "bg-zinc-100 dark:bg-zinc-800 text-zinc-500"
                      }`}
                    >
                      {entry.overridden ? "自定义" : "部署默认"}
                    </span>
                    {dirty && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-400">
                        未保存
                      </span>
                    )}
                  </label>
                  <input
                    value={settingDrafts[key] ?? ""}
                    onChange={(e) => setSettingDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                    placeholder={entry.default}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm font-mono focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                  <p className="text-xs text-zinc-400 mt-1">
                    {meta.hint}。当前生效值：{entry.value}
                  </p>
                </div>
              );
            })}
            {/* Model catalogue, enumerated from the saved base URL's OpenCode gateway */}
            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  可用模型
                </label>
                <button
                  onClick={loadLlmCatalog}
                  disabled={catalogLoading}
                  className="text-xs px-2.5 py-1 rounded-md border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                  title="向当前生效的 LLM Base URL 所在的 OpenCode 网关拉取模型清单"
                >
                  {catalogLoading ? "枚举中…" : "从网关枚举"}
                </button>
                {llmCatalog && (
                  <span className="text-xs text-zinc-400 font-mono break-all">
                    {llmCatalog.plan === "go" ? "OpenCode Go" : "OpenCode 按量付费"} · {llmCatalog.gateway} ·{" "}
                    {llmCatalog.models.length} 个聊天模型
                  </span>
                )}
              </div>
              {catalogError && (
                <p className="text-xs text-red-600 dark:text-red-400 mb-1">{catalogError}</p>
              )}
              {llmCatalog && !llmCatalog.baseUrlComplete && (
                <p className="text-xs text-amber-600 dark:text-amber-400 mb-1">
                  Base URL 应以 /anthropic 结尾，否则生成请求打不到 Messages 端点。
                </p>
              )}
              {llmCatalog && baseUrlDirty && (
                <p className="text-xs text-zinc-400 mb-1">
                  Base URL 有未保存的修改：清单按已保存的值枚举，保存后需要重新枚举。
                </p>
              )}
              {llmCatalog && llmCatalog.models.length > 0 && (
                <>
                  <select
                    value={pickedModelId}
                    onChange={(e) => pickModel(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm font-mono focus:ring-2 focus:ring-blue-500 outline-none"
                  >
                    <option value="">— 选择一个模型，填入上方的 LLM Model —</option>
                    {llmCatalog.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                        {m.id === settings.llm_model?.value ? "（当前生效）" : ""}
                        {` — ${m.name} · ${m.nativeApi || "?"}`}
                      </option>
                    ))}
                  </select>
                  {pickedModel && (
                    <p className="text-xs text-zinc-400 mt-1 break-all">
                      {[
                        pickedModel.inputPrice != null &&
                          `$${pickedModel.inputPrice} / $${pickedModel.outputPrice} 每百万 token（输入 / 输出）`,
                        pickedModel.goMonthlyAllowance != null &&
                          `Go 月额度 $${pickedModel.goMonthlyAllowance}`,
                        pickedModel.peakMultiplier != null && `工作日高峰 ×${pickedModel.peakMultiplier}`,
                        pickedModel.contextLimit != null &&
                          `上下文 ${(pickedModel.contextLimit / 1_000_000).toFixed(1)}M`,
                        pickedModel.trainsOnData && "会用请求数据训练",
                        pickedModel.limitedRegions && "需先在 Console 放开区域",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </>
              )}
              {llmCatalog && llmCatalog.models.length === 0 && (
                <p className="text-xs text-zinc-400">网关没有返回可用的聊天模型。</p>
              )}
            </div>
            <div className="flex gap-2 pt-1">
              <button
                onClick={saveSettings}
                disabled={settingsSaving}
                className="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition-colors"
              >
                {settingsSaving ? "保存中…" : "保存设置"}
              </button>
              <button
                onClick={() =>
                  setSettingDrafts(Object.fromEntries(Object.keys(SETTING_LABELS).map((k) => [k, ""])))
                }
                className="px-4 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                title="清空所有自定义值（保存后回到部署默认）"
              >
                恢复部署默认
              </button>
            </div>
          </div>
        </section>

        {/* API Tokens Section */}
        <section>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            API Tokens
          </h2>
          <div className="p-4 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-4">
            <div className="flex gap-2">
              <input
                value={newTokenName}
                onChange={(e) => setNewTokenName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && createToken()}
                placeholder="给 token 起个名字，如 cue-download-expert"
                className="flex-1 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
              <button
                onClick={createToken}
                disabled={tokenCreating || !newTokenName.trim()}
                className="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition-colors"
              >
                {tokenCreating ? "签发中…" : "签发 Token"}
              </button>
            </div>

            {issuedToken && (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950 border border-amber-300 dark:border-amber-700 space-y-2">
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  ⚠️ 明文只显示这一次（服务器只存哈希），立即复制保存：
                </p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 font-mono text-sm text-zinc-900 dark:text-zinc-100 break-all">
                    {issuedToken}
                  </code>
                  <button
                    onClick={() => navigator.clipboard.writeText(issuedToken)}
                    className="px-3 py-1.5 text-xs rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
                  >
                    复制
                  </button>
                  <button
                    onClick={() => setIssuedToken(null)}
                    className="px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400"
                  >
                    我已保存
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {tokens.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center gap-3 p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{t.name}</span>
                      {t.revokedAt ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-400">已吊销</span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 dark:bg-green-950 text-green-700 dark:text-green-400">有效</span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-400 font-mono">{t.tokenHint}…</div>
                    <div className="text-xs text-zinc-400">
                      创建 {new Date(t.createdAt).toLocaleDateString()} · 使用 {t.useCount} 次 · 最后使用{" "}
                      {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : "从未"}
                    </div>
                  </div>
                  {!t.revokedAt && (
                    <button
                      onClick={() => revokeToken(t)}
                      className="px-3 py-1.5 text-sm rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950 transition-colors"
                    >
                      吊销
                    </button>
                  )}
                </div>
              ))}
              {tokens.length === 0 && (
                <p className="text-sm text-zinc-400">还没有签发过 token。</p>
              )}
              {envTokenCount > 0 && (
                <p className="text-xs text-zinc-400">
                  另有 {envTokenCount} 个环境变量（LUMEN_POD_API_TOKEN）静态 token 仍然有效，作为运维引导用途，修改需重启服务。
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Invite Section */}
        <section>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            Invite User
          </h2>
          <div className="flex gap-2">
            <input
              type="email"
              placeholder="user@example.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendInvite()}
              className="flex-1 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            />
            <button
              onClick={sendInvite}
              className="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
            >
              Send Invite
            </button>
          </div>
        </section>

        {/* Users Section */}
        <section>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            Users ({users.length})
          </h2>
          {loading ? (
            <p className="text-zinc-400">Loading...</p>
          ) : (
            <div className="space-y-2">
              {users.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center gap-3 p-3 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
                >
                  {u.avatar_url ? (
                    <img
                      src={u.avatar_url}
                      alt={u.name || u.email}
                      className="w-10 h-10 rounded-full"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-zinc-200 dark:bg-zinc-700 flex items-center justify-center text-zinc-500 font-medium">
                      {(u.name || u.email)[0].toUpperCase()}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {u.name || u.email}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 text-xs rounded-full ${
                          u.role === "admin"
                            ? "bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-400"
                            : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400"
                        }`}
                      >
                        {u.role}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 text-xs rounded-full ${
                          u.approved
                            ? "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400"
                            : "bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400"
                        }`}
                      >
                        {u.approved ? "approved" : "pending"}
                      </span>
                    </div>
                    <p className="text-sm text-zinc-500 truncate">{u.email}</p>
                    <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                      {u.role === "admin" ? (
                        <span className="px-2 py-0.5 text-xs rounded-md bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 border border-purple-200 dark:border-purple-800">
                          👑 全部权限 (Admin)
                        </span>
                      ) : (
                        <>
                          <button
                            onClick={() => togglePermission(u.id, "can_edit", !!u.can_edit)}
                            className={`px-2 py-0.5 text-xs rounded-md border transition-colors ${
                              u.can_edit
                                ? "bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 border-blue-300 dark:border-blue-800"
                                : "bg-zinc-50 dark:bg-zinc-800/50 text-zinc-400 border-zinc-200 dark:border-zinc-700"
                            }`}
                            title="允许修改视频标签、合集与内容"
                          >
                            {u.can_edit ? "✓ ✏️ 可编辑视频" : "○ ✏️ 可编辑视频"}
                          </button>
                          <button
                            onClick={() => togglePermission(u.id, "can_delete", !!u.can_delete)}
                            className={`px-2 py-0.5 text-xs rounded-md border transition-colors ${
                              u.can_delete
                                ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border-rose-300 dark:border-rose-800"
                                : "bg-zinc-50 dark:bg-zinc-800/50 text-zinc-400 border-zinc-200 dark:border-zinc-700"
                            }`}
                            title="允许删除视频"
                          >
                            {u.can_delete ? "✓ 🗑️ 可删除视频" : "○ 🗑️ 可删除视频"}
                          </button>
                          <button
                            onClick={() => togglePermission(u.id, "can_publish_private", !!u.can_publish_private)}
                            className={`px-2 py-0.5 text-xs rounded-md border transition-colors ${
                              u.can_publish_private
                                ? "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-800"
                                : "bg-zinc-50 dark:bg-zinc-800/50 text-zinc-400 border-zinc-200 dark:border-zinc-700"
                            }`}
                            title="允许发布仅自己可见的私密视频"
                          >
                            {u.can_publish_private ? "✓ 🔒 可发私密视频" : "○ 🔒 可发私密视频"}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    {!u.approved && (
                      <button
                        onClick={() => approveUser(u.id)}
                        className="px-2.5 py-1 text-xs rounded-md bg-green-600 hover:bg-green-700 text-white transition-colors"
                      >
                        Approve
                      </button>
                    )}
                    <button
                      onClick={() => toggleRole(u.id, u.role)}
                      className="px-2.5 py-1 text-xs rounded-md bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 text-zinc-700 dark:text-zinc-300 transition-colors"
                      title={`Switch to ${u.role === "admin" ? "member" : "admin"}`}
                    >
                      {u.role === "admin" ? "↓ Member" : "↑ Admin"}
                    </button>
                    <button
                      onClick={() => deleteUser(u.id)}
                      className="px-2.5 py-1 text-xs rounded-md bg-red-100 dark:bg-red-900/30 hover:bg-red-200 dark:hover:bg-red-900/50 text-red-700 dark:text-red-400 transition-colors"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Invites Section */}
        {invites.length > 0 && (
          <section>
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
              Pending Invites
            </h2>
            <div className="space-y-2">
              {invites.map((inv) => (
                <div
                  key={inv.id}
                  className="flex items-center gap-3 p-3 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
                >
                  <div className="flex-1">
                    <span className="text-zinc-900 dark:text-zinc-100">{inv.email}</span>
                    <span className="text-xs text-zinc-400 ml-2">
                      invited {new Date(inv.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  {inv.accepted_at && (
                    <span className="text-xs text-green-600 dark:text-green-400">✓ accepted</span>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
