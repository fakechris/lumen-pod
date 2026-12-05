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

/** Where a key comes from, as every profile listing and the effective config say. */
interface LlmKeyState {
  /** The variable the key is read from. The key itself never reaches the panel. */
  keyEnv: string;
  /** "saved": typed in the panel and sealed in the database. "env": the environment's
   * value. "none": unset, or saved but no longer readable. */
  keySource: "saved" | "env" | "none";
  keySet: boolean;
  /** A value is saved for the variable but cannot be opened: JWT_SECRET changed since. */
  keyUnreadable: boolean;
  /** `····abcd` when a value is saved; the rest of it is never listed. */
  savedKeyHint: string | null;
}

/** One retained LLM configuration, as `GET /api/admin/llm/profiles` lists it. */
interface LlmProfile extends LlmKeyState {
  id: string;
  name: string;
  baseUrl: string;
  /** The model asked now: a stored override, else the profile's own. */
  model: string;
  defaultModel: string;
  builtin: boolean;
  active: boolean;
}

/** The profile list, which is also how every write to the profiles answers. */
interface LlmProfileList {
  /** Empty while none is on record: generation then uses the deployment's own variables. */
  activeProfileId: string;
  profiles: LlmProfile[];
  /** What the next generation will use. */
  effective: { profile: string; baseUrl: string; model: string } & LlmKeyState;
}

/** `POST /api/admin/llm/profiles/{id}/verify`: whether the endpoint took the key. */
interface LlmKeyCheck {
  /** What was checked, so a result is not shown for another key or another model. */
  checkedFor: string;
  ok: boolean;
  status?: number | null;
  message?: string | null;
}

/** What a custom profile is created or edited from. */
interface ProfileDraft {
  name: string;
  baseUrl: string;
  model: string;
  keyEnv: string;
}

const EMPTY_DRAFT: ProfileDraft = { name: "", baseUrl: "", model: "", keyEnv: "" };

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

/** `GET /api/admin/llm/models`: the chat models an OpenCode gateway offers. */
interface LlmModelCatalog {
  gateway: string;
  plan: "go" | "pay-as-you-go";
  /** The Base URL the list was enumerated for. */
  baseUrl: string;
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

/** A picker the model catalogue can be enumerated for: a profile on record, or the form. */
const NEW_PROFILE_PICKER = "new";
const PICKER_PREFIX = "profile:";
const profilePicker = (id: string) => PICKER_PREFIX + id;

const inputClass =
  "px-3 py-1.5 rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm font-mono focus:ring-2 focus:ring-blue-500 outline-none";
const primaryButton =
  "px-3 py-1.5 text-xs rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition-colors";
const quietButton =
  "px-3 py-1.5 text-xs rounded-md border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors";
const dangerButton =
  "px-3 py-1.5 text-xs rounded-md border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950 disabled:opacity-50 transition-colors";
const BADGE_TONES = {
  gray: "bg-zinc-100 dark:bg-zinc-800 text-zinc-500",
  blue: "bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-400",
  green: "bg-green-100 dark:bg-green-950 text-green-700 dark:text-green-400",
  red: "bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-400",
};
const badge = (tone: keyof typeof BADGE_TONES) => `text-[10px] px-1.5 py-0.5 rounded font-mono ${BADGE_TONES[tone]}`;

/** Whether a value is saved for the key's variable, readable or not. */
const hasSavedKey = (key: LlmKeyState) => key.keySource === "saved" || key.keyUnreadable;

/** The one line the panel says about a key: where it comes from, and at most its last four
 * characters. */
function keyBadge(key: LlmKeyState): { tone: keyof typeof BADGE_TONES; text: string; title: string } {
  if (key.keyUnreadable) {
    return {
      tone: "red",
      text: "key 无法解密，请重新填写",
      title: `${key.keyEnv} 在后台保存过，但现在的 JWT_SECRET 解不开它：换回原来的 JWT_SECRET，或重新填写`,
    };
  }
  if (key.keySource === "saved") {
    return {
      tone: "blue",
      text: `key 已保存 ${key.savedKeyHint ?? ""}`.trim(),
      title: `保存在后台，优先于环境变量 ${key.keyEnv}；清除后回到环境变量`,
    };
  }
  if (key.keySource === "env") {
    return {
      tone: "gray",
      text: `key 来自环境变量 · ${key.keyEnv}`,
      title: "可以在下面填写；后台保存的值优先于环境变量",
    };
  }
  return {
    tone: "red",
    text: `key 未设置 · ${key.keyEnv}`,
    title: "在下面填写，或设置这个环境变量后重启服务",
  };
}

/** How the effective line names a key: where it comes from, never what it is. */
function keyStateText(key: LlmKeyState): string {
  if (key.keyUnreadable) return "无法解密";
  if (key.keySource === "saved") return `后台保存 ${key.savedKeyHint ?? ""}`.trim();
  if (key.keySource === "env") return "来自环境变量";
  return "未设置";
}

export default function AdminPage() {
  const { user, loading: authLoading } = useAuth();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [profiles, setProfiles] = useState<LlmProfileList | null>(null);
  // What is typed in each profile's model field; filled from the list until edited.
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  // What is typed in each profile's key field. Never filled from the list: a saved key is
  // not sent back, so there is nothing to fill it with.
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  // The last key check of each profile.
  const [keyChecks, setKeyChecks] = useState<Record<string, LlmKeyCheck>>({});
  // The profile write in flight, so the others wait rather than race it.
  const [profileBusy, setProfileBusy] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ProfileDraft>(EMPTY_DRAFT);
  const [newProfile, setNewProfile] = useState<ProfileDraft>(EMPTY_DRAFT);
  // The key a new profile is created with, if any.
  const [newProfileKey, setNewProfileKey] = useState("");
  // The catalogue belongs to one picker at a time: the one it was last enumerated for.
  const [catalogFor, setCatalogFor] = useState<string | null>(null);
  const [llmCatalog, setLlmCatalog] = useState<LlmModelCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState<string | null>(null);
  const [catalogErrorFor, setCatalogErrorFor] = useState<string | null>(null);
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

  const applyProfiles = (data: LlmProfileList) => {
    setProfiles(data);
    setModelDrafts((prev) =>
      Object.fromEntries(data.profiles.map((p) => [p.id, prev[p.id] ?? p.model]))
    );
  };

  const fetchData = useCallback(async () => {
    try {
      const [usersRes, invitesRes, profilesRes, tokensRes] = await Promise.all([
        fetch("/api/admin/users", { credentials: "include" }),
        fetch("/api/admin/invites", { credentials: "include" }),
        fetch("/api/admin/llm/profiles", { credentials: "include" }),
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
      if (profilesRes.ok) {
        applyProfiles((await profilesRes.json()) as LlmProfileList);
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

  const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message) || fallback;

  // Every profile write answers with the list, or an error to show.
  const writeProfiles = async (path: string, init: RequestInit) => {
    const res = await fetch(`/api/admin/llm/profiles${path}`, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const list = data as LlmProfileList;
    applyProfiles(list);
    return list;
  };

  // One write at a time: each of them rewrites the whole custom-profile list.
  const runProfileWrite = async (key: string, work: () => Promise<void>) => {
    setProfileBusy(key);
    try {
      await work();
    } catch (e) {
      setMessage(errorText(e, "操作失败"));
    } finally {
      setProfileBusy(null);
    }
  };

  // Enumerates for one picker: a profile's own Base URL and key, or the new-profile form's
  // draft. The list is only ever shown under the picker it was enumerated for.
  const loadCatalog = async (picker: string, query: Record<string, string>) => {
    setCatalogLoading(picker);
    setCatalogErrorFor(null);
    try {
      const res = await fetch(`/api/admin/llm/models?${new URLSearchParams(query)}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const catalog = data as LlmModelCatalog;
      setLlmCatalog(catalog);
      setCatalogFor(picker);
      const typed =
        picker === NEW_PROFILE_PICKER
          ? newProfile.model
          : (modelDrafts[picker.slice(PICKER_PREFIX.length)] ?? "");
      setPickedModelId(catalog.models.some((m) => m.id === typed) ? typed : "");
    } catch (e) {
      setLlmCatalog(null);
      setCatalogFor(null);
      setCatalogErrorFor(picker);
      setCatalogError(errorText(e, "枚举失败"));
    } finally {
      setCatalogLoading(null);
    }
  };

  // Picking a model fills the field; 保存 (or 新建) is still what makes it count.
  const pickModel = (id: string) => {
    setPickedModelId(id);
    if (!id || catalogFor === null) return;
    if (catalogFor === NEW_PROFILE_PICKER) {
      setNewProfile((prev) => ({ ...prev, model: id }));
    } else {
      setModelDrafts((prev) => ({ ...prev, [catalogFor.slice(PICKER_PREFIX.length)]: id }));
    }
  };

  const pickedModel = llmCatalog?.models.find((m) => m.id === pickedModelId) ?? null;
  // Nothing else is sent while a write or an enumeration is in flight.
  const idle = profileBusy === null && catalogLoading === null;

  // What one picker was told: the list it was enumerated for, or why there is none.
  const catalogBlock = (picker: string, draftBaseUrl?: string) => {
    if (catalogLoading === picker) {
      return <p className="text-xs text-zinc-400 mt-2">枚举中…</p>;
    }
    if (catalogErrorFor === picker && catalogError) {
      return <p className="text-xs text-red-600 dark:text-red-400 mt-2">{catalogError}</p>;
    }
    if (catalogFor !== picker || !llmCatalog) return null;
    // A draft's Base URL can change under the list; a stored profile's cannot.
    const stale = draftBaseUrl !== undefined && draftBaseUrl.trim() !== llmCatalog.baseUrl;
    return (
      <div className="mt-2 space-y-1">
        <p className="text-xs text-zinc-400 font-mono break-all">
          {llmCatalog.plan === "go" ? "OpenCode Go" : "OpenCode 按量付费"} · {llmCatalog.gateway} ·{" "}
          {llmCatalog.models.length} 个聊天模型
        </p>
        {!llmCatalog.baseUrlComplete && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            Base URL 应以 /anthropic 结尾，否则生成请求打不到 Messages 端点。
          </p>
        )}
        {stale && (
          <p className="text-xs text-zinc-400 break-all">
            Base URL 改过了：这份清单是按 {llmCatalog.baseUrl} 枚举的，需要重新枚举。
          </p>
        )}
        {llmCatalog.models.length === 0 ? (
          <p className="text-xs text-zinc-400">网关没有返回可用的聊天模型。</p>
        ) : (
          <>
            <select
              value={pickedModelId}
              onChange={(e) => pickModel(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm font-mono focus:ring-2 focus:ring-blue-500 outline-none"
            >
              <option value="">— 选择一个模型，填入模型框 —</option>
              {llmCatalog.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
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
      </div>
    );
  };

  // The key field of one profile: type a value to save it for the variable, forget what is
  // saved, or check the key that would be sent. Nothing here shows a saved key.
  const keyRow = (profile: LlmProfile) => {
    const typed = keyDrafts[profile.id] ?? "";
    const check = keyChecks[profile.id];
    const shared = (profiles?.profiles ?? []).filter((p) => p.keyEnv === profile.keyEnv && p.id !== profile.id);
    return (
      <div className="mt-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">key</span>
          <input
            type="password"
            value={typed}
            onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [profile.id]: e.target.value }))}
            onKeyDown={(e) => e.key === "Enter" && saveKey(profile)}
            placeholder={hasSavedKey(profile) ? "重新填写会替换已保存的值" : `填 ${profile.keyEnv} 的值`}
            autoComplete="new-password"
            spellCheck={false}
            aria-label={`「${profile.name}」的 key`}
            className={`${inputClass} flex-1 min-w-48`}
          />
          <button onClick={() => saveKey(profile)} disabled={!idle || typed.trim() === ""} className={primaryButton}>
            保存 key
          </button>
          {hasSavedKey(profile) && (
            <button onClick={() => clearKey(profile)} disabled={!idle} className={dangerButton}>
              清除
            </button>
          )}
          <button
            onClick={() => verifyKey(profile)}
            disabled={!idle}
            className={quietButton}
            title="用这组配置当前生效的 key 发一个最小的请求：能用，或是网关拒绝的原因"
          >
            {profileBusy === `${profile.id}:verify` ? "验证中…" : "验证"}
          </button>
        </div>
        <p className="text-xs text-zinc-400 mt-1 break-all">
          保存到 {profile.keyEnv}
          {shared.length > 0 && `，「${shared.map((p) => p.name).join("」「")}」共用这个值`}
          {profile.keySource === "env" && "；后台保存的值优先于环境变量，清除后回到它"}
          {profile.keySource === "none" && !profile.keyUnreadable && "；也可以在 .env 里放这个变量并重启 api 容器"}
        </p>
        {check?.checkedFor === checkedFor(profile) && (
          <p
            className={`text-xs mt-1 break-all ${check.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
          >
            {check.ok ? "验证通过：" : "验证未通过："}
            {check.message}
          </p>
        )}
      </div>
    );
  };

  const storedModel = (list: LlmProfileList, id: string) =>
    list.profiles.find((p) => p.id === id)?.model ?? "";

  const activateProfile = (profile: LlmProfile) => {
    if (!profile.keySet) {
      const why = profile.keyUnreadable
        ? `保存的 key 无法解密（${profile.keyEnv}），需要重新填写`
        : `key 未设置（${profile.keyEnv}）`;
      if (!confirm(`「${profile.name}」的${why}，启用后生成会失败。仍要启用吗？`)) return;
    }
    return runProfileWrite(profile.id, async () => {
      await writeProfiles(`/${profile.id}/activate`, { method: "POST" });
      setMessage(`已启用「${profile.name}」，下一次生成立即生效`);
    });
  };

  // An empty model asks for the profile's own default again.
  const saveModel = (profile: LlmProfile, model: string) =>
    runProfileWrite(`${profile.id}:model`, async () => {
      const list = await writeProfiles(`/${profile.id}/model`, {
        method: "PATCH",
        body: JSON.stringify({ model }),
      });
      const saved = storedModel(list, profile.id);
      setModelDrafts((prev) => ({ ...prev, [profile.id]: saved }));
      setMessage(`「${profile.name}」的模型已设为 ${saved}，下一次生成立即生效`);
    });

  // What a key check checked. A result is only shown while the profile still reads the
  // same key and asks the same model.
  const checkedFor = (profile: LlmProfile) =>
    `${profile.keySource}|${profile.savedKeyHint ?? ""}|${profile.model}`;

  const forgetCheck = (id: string) =>
    setKeyChecks((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

  // Saves what is typed for the profile's variable, sealed. From then on it is what every
  // profile reading that variable sends, without a restart. It is sent once, and cleared
  // here as soon as it is saved: the panel only ever hears the last four characters back.
  const saveKey = (profile: LlmProfile) => {
    const key = (keyDrafts[profile.id] ?? "").trim();
    if (!idle || key === "") return;
    return runProfileWrite(`${profile.id}:key`, async () => {
      await writeProfiles(`/${profile.id}/key`, { method: "PATCH", body: JSON.stringify({ key }) });
      setKeyDrafts((prev) => ({ ...prev, [profile.id]: "" }));
      forgetCheck(profile.id);
      setMessage(`「${profile.name}」的 key 已保存到 ${profile.keyEnv}，下一次生成立即生效`);
    });
  };

  // Forgets what is saved for the variable, in every profile reading it: the
  // environment's value, if any, applies again.
  const clearKey = (profile: LlmProfile) => {
    const shared = (profiles?.profiles ?? []).filter((p) => p.keyEnv === profile.keyEnv && p.id !== profile.id);
    const together =
      shared.length > 0 ? `；「${shared.map((p) => p.name).join("」「")}」读的是同一个变量，也会一起清除` : "";
    if (!confirm(`清除「${profile.name}」保存的 key${together}？清除后回到 .env 里的 ${profile.keyEnv}。`)) return;
    return runProfileWrite(`${profile.id}:key`, async () => {
      await writeProfiles(`/${profile.id}/key`, { method: "DELETE" });
      forgetCheck(profile.id);
      setMessage(`已清除「${profile.name}」保存的 key，回到 .env 里的 ${profile.keyEnv}`);
    });
  };

  // Checks the key the profile would send — saved, or from the environment — by sending
  // one smallest request. The answer is a status and the gateway's words, never the key.
  const verifyKey = (profile: LlmProfile) =>
    runProfileWrite(`${profile.id}:verify`, async () => {
      forgetCheck(profile.id);
      const res = await fetch(`/api/admin/llm/profiles/${profile.id}/verify`, {
        method: "POST",
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as LlmKeyCheck & { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setKeyChecks((prev) => ({ ...prev, [profile.id]: { ...data, checkedFor: checkedFor(profile) } }));
    });

  const canCreateProfile =
    newProfile.name.trim() !== "" &&
    newProfile.baseUrl.trim() !== "" &&
    newProfile.model.trim() !== "";

  const createProfile = () =>
    runProfileWrite(NEW_PROFILE_PICKER, async () => {
      const key = newProfileKey.trim();
      const list = await writeProfiles("", {
        method: "POST",
        body: JSON.stringify(key ? { ...newProfile, key } : newProfile),
      });
      const created = list.profiles.find((p) => !profiles?.profiles.some((known) => known.id === p.id));
      setNewProfile(EMPTY_DRAFT);
      setNewProfileKey("");
      setLlmCatalog(null);
      setCatalogFor(null);
      const withKey = created && key && hasSavedKey(created) ? "，key 已保存" : "";
      setMessage(created ? `已新建「${created.name}」${withKey}；点它前面的单选框即可启用` : "已新建配置");
    });

  const startEdit = (profile: LlmProfile) => {
    setEditingId(profile.id);
    setEditDraft({
      name: profile.name,
      baseUrl: profile.baseUrl,
      model: modelDrafts[profile.id] ?? profile.model,
      keyEnv: profile.keyEnv,
    });
  };

  const saveEdit = (profile: LlmProfile) =>
    runProfileWrite(profile.id, async () => {
      const list = await writeProfiles(`/${profile.id}`, { method: "PATCH", body: JSON.stringify(editDraft) });
      setEditingId(null);
      setModelDrafts((prev) => ({ ...prev, [profile.id]: storedModel(list, profile.id) }));
      setMessage(`「${list.profiles.find((p) => p.id === profile.id)?.name ?? profile.name}」已保存`);
    });

  const deleteProfile = (profile: LlmProfile) => {
    if (!confirm(`确定删除配置「${profile.name}」吗？`)) return;
    return runProfileWrite(profile.id, async () => {
      await writeProfiles(`/${profile.id}`, { method: "DELETE" });
      setEditingId((id) => (id === profile.id ? null : id));
      setMessage(`已删除「${profile.name}」`);
    });
  };

  // The variable a new profile reads its key from, and who reads it already.
  const newKeyEnv = newProfile.keyEnv.trim() || "LLM_API_KEY";
  const newKeyShared = (profiles?.profiles ?? []).filter((p) => p.keyEnv === newKeyEnv);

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

        {/* LLM profiles: every configuration kept, one of them active */}
        <section>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4">
            Settings
          </h2>
          <div className="p-4 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-4">
            <p className="text-xs text-zinc-400">
              多组 LLM 配置都留着，切换只改启用哪一组：下一次生成立即生效，不用改 .env、不用重启。
              key 可以直接在这里填，保存后优先于 .env 里的同名变量；保存过的值只显示末 4 位，不会再显示明文。
            </p>
            {profiles && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 break-all">
                当前生效：{profiles.effective.profile} · {profiles.effective.model} ·{" "}
                {profiles.effective.baseUrl} · {profiles.effective.keyEnv}（
                {keyStateText(profiles.effective)}）
              </p>
            )}
            {profiles && profiles.activeProfileId === "" && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                没有启用任何一组：按部署的环境变量调用。
              </p>
            )}
            <div className="space-y-3">
              {profiles?.profiles.map((profile) => {
                const picker = profilePicker(profile.id);
                const draft = modelDrafts[profile.id] ?? profile.model;
                const key = keyBadge(profile);
                return (
                  <div
                    key={profile.id}
                    className={`p-3 rounded-lg border ${
                      profile.active
                        ? "border-blue-400 dark:border-blue-600 bg-blue-50 dark:bg-blue-950/40"
                        : "border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="llm-active-profile"
                          checked={profile.active}
                          disabled={!idle || profile.active}
                          onChange={() => activateProfile(profile)}
                          aria-label={`启用「${profile.name}」`}
                          title="启用这组配置"
                          className="accent-blue-600"
                        />
                        <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {profile.name}
                        </span>
                      </label>
                      <span className={badge(profile.builtin ? "gray" : "blue")}>
                        {profile.builtin ? "内置" : "自定义"}
                      </span>
                      {profile.active && <span className={badge("green")}>启用中</span>}
                      <span className={badge(key.tone)} title={key.title}>
                        {key.text}
                      </span>
                    </div>
                    {editingId === profile.id ? (
                      <div className="mt-2 space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            value={editDraft.name}
                            onChange={(e) => setEditDraft((prev) => ({ ...prev, name: e.target.value }))}
                            placeholder="名称"
                            aria-label="配置名称"
                            className={inputClass}
                          />
                          <input
                            value={editDraft.baseUrl}
                            onChange={(e) => setEditDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
                            placeholder="Base URL"
                            aria-label="配置 Base URL"
                            className={inputClass}
                          />
                          <input
                            value={editDraft.model}
                            onChange={(e) => setEditDraft((prev) => ({ ...prev, model: e.target.value }))}
                            placeholder="模型"
                            aria-label="配置模型"
                            className={inputClass}
                          />
                          <input
                            value={editDraft.keyEnv}
                            onChange={(e) => setEditDraft((prev) => ({ ...prev, keyEnv: e.target.value }))}
                            placeholder="key 的环境变量名，留空为 LLM_API_KEY"
                            aria-label="配置 key 的环境变量名"
                            className={inputClass}
                          />
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => saveEdit(profile)}
                            disabled={
                              !idle ||
                              editDraft.name.trim() === "" ||
                              editDraft.baseUrl.trim() === "" ||
                              editDraft.model.trim() === ""
                            }
                            className={primaryButton}
                          >
                            保存
                          </button>
                          <button onClick={() => setEditingId(null)} disabled={!idle} className={quietButton}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="text-xs text-zinc-400 font-mono break-all mt-1">{profile.baseUrl}</p>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">模型</span>
                          <input
                            value={draft}
                            onChange={(e) =>
                              setModelDrafts((prev) => ({ ...prev, [profile.id]: e.target.value }))
                            }
                            aria-label={`「${profile.name}」的模型`}
                            className={`${inputClass} flex-1 min-w-48`}
                          />
                          <button
                            onClick={() => saveModel(profile, draft)}
                            disabled={!idle || draft.trim() === "" || draft.trim() === profile.model}
                            className={primaryButton}
                          >
                            保存
                          </button>
                          {profile.model !== profile.defaultModel && (
                            <button
                              onClick={() => saveModel(profile, "")}
                              disabled={!idle}
                              className={quietButton}
                              title={`恢复为这组配置的默认模型 ${profile.defaultModel}`}
                            >
                              恢复默认
                            </button>
                          )}
                          <button
                            onClick={() => loadCatalog(picker, { profileId: profile.id })}
                            disabled={!idle}
                            className={quietButton}
                            title="用这组配置自己的 Base URL 和 key 拉 OpenCode 网关的模型清单，不必先启用"
                          >
                            {catalogLoading === picker ? "枚举中…" : "从网关枚举"}
                          </button>
                          {!profile.builtin && (
                            <>
                              <button onClick={() => startEdit(profile)} disabled={!idle} className={quietButton}>
                                编辑
                              </button>
                              <button
                                onClick={() => deleteProfile(profile)}
                                disabled={!idle || profile.active}
                                className={dangerButton}
                                title={profile.active ? "正在启用的配置不能删除：先启用另一组" : undefined}
                              >
                                删除
                              </button>
                            </>
                          )}
                        </div>
                        {catalogBlock(picker)}
                        {keyRow(profile)}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
              <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">新建配置</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={newProfile.name}
                  onChange={(e) => setNewProfile((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="名称，如 DeepSeek"
                  aria-label="新配置的名称"
                  className={inputClass}
                />
                <input
                  value={newProfile.baseUrl}
                  onChange={(e) => setNewProfile((prev) => ({ ...prev, baseUrl: e.target.value }))}
                  placeholder="Base URL，如 https://api.deepseek.com/anthropic"
                  aria-label="新配置的 Base URL"
                  className={inputClass}
                />
                <input
                  value={newProfile.model}
                  onChange={(e) => setNewProfile((prev) => ({ ...prev, model: e.target.value }))}
                  placeholder="模型，如 deepseek-chat"
                  aria-label="新配置的模型"
                  className={inputClass}
                />
                <input
                  value={newProfile.keyEnv}
                  onChange={(e) => setNewProfile((prev) => ({ ...prev, keyEnv: e.target.value }))}
                  placeholder="key 的环境变量名，留空为 LLM_API_KEY"
                  aria-label="新配置 key 的环境变量名"
                  className={inputClass}
                />
              </div>
              <input
                type="password"
                value={newProfileKey}
                onChange={(e) => setNewProfileKey(e.target.value)}
                placeholder="key（可不填）：随配置一起保存，优先于环境变量"
                aria-label="新配置的 key"
                autoComplete="new-password"
                spellCheck={false}
                className={`${inputClass} w-full sm:col-span-2`}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={createProfile}
                  disabled={!idle || !canCreateProfile}
                  className={primaryButton}
                >
                  {profileBusy === NEW_PROFILE_PICKER ? "新建中…" : "新建"}
                </button>
                <button
                  onClick={() =>
                    loadCatalog(NEW_PROFILE_PICKER, { baseUrl: newProfile.baseUrl, keyEnv: newProfile.keyEnv })
                  }
                  disabled={!idle || newProfile.baseUrl.trim() === ""}
                  className={quietButton}
                  title="按表单里的 Base URL 拉 OpenCode 网关的模型清单，不必先新建"
                >
                  {catalogLoading === NEW_PROFILE_PICKER ? "枚举中…" : "从网关枚举"}
                </button>
              </div>
              <p className="text-xs text-zinc-400 break-all">
                key 可不填，只能是 LLM_API_KEY 或 LLM_API_KEY_ 开头的变量。填了就保存到 {newKeyEnv}
                {newKeyShared.length > 0 && `，替换「${newKeyShared.map((p) => p.name).join("」「")}」现在用的 key`}
                ；不填则在 .env 里放这个变量并重启 api 容器。枚举模型用的是已保存的 key 或环境变量，新填的
                key 要新建后才用上。
              </p>
              {catalogBlock(NEW_PROFILE_PICKER, newProfile.baseUrl)}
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
