import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertCircle,
  Check,
  CircleCheck,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldAlert,
  UserPlus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  evaluatePasswordRules,
  validateDeviceName,
  validateEmail,
  validateLoginPassword,
  validateRegisterPassword,
} from "@/lib/auth-crypto";
import { AuthClientError, detectCurrentDevice } from "@/lib/auth-client";
import { useAuth } from "@/lib/auth-context";

export type AuthDialogTab = "login" | "register" | "forgot";

export interface AuthDialogProps {
  open: boolean;
  initialTab?: AuthDialogTab;
  initialEmail?: string;
  onClose: () => void;
  onAuthenticated?: (message: string) => void;
}

interface FormFieldErrors {
  email?: string;
  password?: string;
  confirmPassword?: string;
  deviceName?: string;
  ackNoRecovery?: string;
  token?: string;
}

const TABS: readonly { id: AuthDialogTab; label: string }[] = [
  { id: "login", label: "登录" },
  { id: "register", label: "注册" },
  { id: "forgot", label: "忘记密码" },
] as const;

/**
 * 同步账号认证弹窗（登录 / 注册 / 忘记密码三表单，严格遵守 LAYOUT-SYSTEM-V1 size="md" 448px）：
 * - 校验错误行内显示并经 aria-invalid / aria-describedby 关联，提交失败聚焦首个出错控件
 * - 提交中禁用按钮与输入并以静态文案防重复提交（禁用转圈动画）
 * - Enter 提交、Esc 取消并精确回收焦点至触发按钮
 * - 注册表单强制勾选「忘记密码无法恢复云端数据」，未勾选禁用提交
 */
export function AuthDialog({
  open,
  initialTab = "login",
  initialEmail = "",
  onClose,
  onAuthenticated,
}: AuthDialogProps) {
  const { login, register, consumeResetToken } = useAuth();
  const idPrefix = useId();

  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const submittingRef = useRef(false);
  const tabRefs = useRef<Record<AuthDialogTab, HTMLButtonElement | null>>({
    login: null,
    register: null,
    forgot: null,
  });
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);
  const deviceNameRef = useRef<HTMLInputElement | null>(null);
  const ackCheckboxRef = useRef<HTMLInputElement | null>(null);
  const resetTokenRef = useRef<HTMLInputElement | null>(null);

  const defaultDevice = useMemo(() => detectCurrentDevice(), []);

  const [tab, setTab] = useState<AuthDialogTab>(initialTab);
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [deviceName, setDeviceName] = useState(defaultDevice.deviceName);
  const [ackNoRecovery, setAckNoRecovery] = useState(false);
  const [resetToken, setResetToken] = useState("");

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<{
    tone: "info" | "positive" | "warning";
    title: string;
    detail: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyLabel, setBusyLabel] = useState("正在提交…");
  const [liveMessage, setLiveMessage] = useState("");

  // 打开时捕获触发元素并重置表单状态
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      submittingRef.current = false;
      setTab(initialTab);
      setEmail(initialEmail);
      setPassword("");
      setConfirmPassword("");
      setDeviceName(defaultDevice.deviceName);
      setAckNoRecovery(false);
      setResetToken("");
      setShowPassword(false);
      setShowConfirmPassword(false);
      setFieldErrors({});
      setFormError(null);
      setFormNotice(null);
      setSubmitting(false);
      setLiveMessage("");
      setTimeout(() => emailRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, initialTab, initialEmail, defaultDevice.deviceName]);

  const passwordRules = useMemo(
    () => evaluatePasswordRules(password, email),
    [password, email],
  );

  const hasUserInput = Boolean(
    email.trim() || password || confirmPassword || resetToken.trim() || ackNoRecovery,
  );

  const clearErrorFor = (key: keyof FormFieldErrors) => {
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
    if (formError) setFormError(null);
    if (formNotice) setFormNotice(null);
  };

  const switchTab = (next: AuthDialogTab) => {
    if (submittingRef.current) return;
    setTab(next);
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
    setFieldErrors({});
    setFormError(null);
    setFormNotice(null);
    const label = TABS.find((t) => t.id === next)?.label ?? next;
    setLiveMessage(`已切换到${label}表单`);
    setTimeout(() => emailRef.current?.focus(), 20);
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;
    if (nextIdx == null) return;
    e.preventDefault();
    const nextTab = TABS[nextIdx]?.id;
    if (!nextTab) return;
    switchTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const focusFirstError = (errs: FormFieldErrors) => {
    if (errs.email) emailRef.current?.focus();
    else if (errs.password) passwordRef.current?.focus();
    else if (errs.confirmPassword) confirmPasswordRef.current?.focus();
    else if (errs.deviceName) deviceNameRef.current?.focus();
    else if (errs.ackNoRecovery) ackCheckboxRef.current?.focus();
    else if (errs.token) resetTokenRef.current?.focus();
  };

  const handleClose = () => {
    if (submittingRef.current) return;
    onClose();
  };

  const validateCurrentTab = (): FormFieldErrors => {
    const errs: FormFieldErrors = {};
    const emailErr = validateEmail(email);
    if (emailErr) errs.email = emailErr;

    if (tab === "login") {
      const pwErr = validateLoginPassword(password);
      if (pwErr) errs.password = pwErr;
      const devErr = validateDeviceName(deviceName);
      if (devErr) errs.deviceName = devErr;
    } else if (tab === "register") {
      const pwErr = validateRegisterPassword(password, email);
      if (pwErr) errs.password = pwErr;
      if (!confirmPassword) {
        errs.confirmPassword = "请再次输入主密码进行确认";
      } else if (confirmPassword !== password) {
        errs.confirmPassword = "两次输入的主密码不一致，请重新核对";
      }
      const devErr = validateDeviceName(deviceName);
      if (devErr) errs.deviceName = devErr;
      if (!ackNoRecovery) {
        errs.ackNoRecovery = "必须勾选确认「忘记密码无法恢复云端数据」后才能注册";
      }
    } else if (tab === "forgot") {
      const trimmedToken = resetToken.trim();
      if (trimmedToken && trimmedToken.length < 12) {
        errs.token = "重置令牌格式不完整（服务端签发令牌以 ys_et_ 开头）";
      }
    }
    return errs;
  };

  const runSubmit = async () => {
    if (submittingRef.current) return;
    setFormError(null);
    setFormNotice(null);

    const errs = validateCurrentTab();
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setLiveMessage("请先修正表单中的校验错误");
      focusFirstError(errs);
      return;
    }

    setFieldErrors({});
    submittingRef.current = true;
    setSubmitting(true);

    try {
      if (tab === "login") {
        setBusyLabel("正在登录…");
        setLiveMessage("正在验证账号并建立加密会话…");
        const receipt = await login({
          email,
          password,
          deviceName,
        });
        setPassword("");
        const msg = `已登录 ${receipt.email}（设备：${receipt.deviceName}）`;
        onAuthenticated?.(msg);
        onClose();
      } else if (tab === "register") {
        setBusyLabel("正在派生密钥并注册…");
        setLiveMessage("正在本机封装数据密钥并向同步服务注册账号…");
        const res = await register({
          email,
          password,
          deviceName,
        });
        setPassword("");
        setConfirmPassword("");
        if (res.autoLoggedIn) {
          const msg = `已注册并登录 ${res.email}（端到端密钥已在本机封装）`;
          onAuthenticated?.(msg);
          onClose();
        } else {
          setTab("login");
          setFormNotice({
            tone: "warning",
            title: "账号注册成功，请完成登录",
            detail: res.autoLoginError ?? "请使用刚设置的邮箱与主密码登录本设备。",
          });
          setLiveMessage("账号已注册，请继续登录");
          setTimeout(() => passwordRef.current?.focus(), 30);
        }
      } else {
        const trimmedToken = resetToken.trim();
        if (!trimmedToken) {
          // 诚实告知：yunshud v1 回环无 SMTP 发信通道，绝不伪造“已发送邮件”
          setFormNotice({
            tone: "info",
            title: "当前同步服务（v1 本机回环）未接入邮件发送通道",
            detail:
              "云枢采用端到端加密，服务端无法代发“找回原密码”链接，也不能解密历史云端密文。若你持有本机签发的一次性令牌（ys_et_…），请在上方填入后核验；否则请先在「设置 → 数据」导出或备份本机 SQLite 账本（本地记账完全不受影响），再注册新账号重新同步。",
          });
          setLiveMessage("已显示端到端密码重置说明，当前服务未接入外部发信通道");
          return;
        }
        setBusyLabel("正在核验令牌…");
        setLiveMessage("正在向同步服务核验一次性重置令牌…");
        const consumed = await consumeResetToken(trimmedToken);
        setResetToken("");
        setFormNotice({
          tone: "positive",
          title: `一次性令牌核验通过（账号 ${consumed.user_id}）`,
          detail:
            "令牌已单次消费并记入服务端审计链。由于端到端加密无法恢复遗忘的主密码及旧密文，请保留本地 SQLite 账本备份，并在新会话中重新设定同步账号或使用已知密码登录。",
        });
        setLiveMessage(`一次性重置令牌核验通过，账号 ${consumed.user_id}`);
      }
    } catch (err) {
      if (err instanceof AuthClientError) {
        if (err.field && err.field !== "ackNoRecovery") {
          const nextErrs: FormFieldErrors = { [err.field]: err.message };
          setFieldErrors(nextErrs);
          focusFirstError(nextErrs);
        } else {
          setFormError(err.message);
        }
        setLiveMessage(err.message);
      } else {
        const fallback = "操作未能完成，请检查同步服务连接与输入内容后重试；本地记账不受影响";
        setFormError(fallback);
        setLiveMessage(fallback);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void runSubmit();
  };

  // 统一处理输入框内 Enter 提交（避开中文输入法组合态，同时保证注册页未勾选时也能立即行内报错）
  const handleFormKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (
      e.key === "Enter" &&
      !e.nativeEvent.isComposing &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      const target = e.target as HTMLElement | null;
      if (target && target.tagName === "INPUT") {
        e.preventDefault();
        if (!submittingRef.current) {
          void runSubmit();
        }
      }
    }
  };

  const emailId = `${idPrefix}-email`;
  const emailErrId = `${idPrefix}-email-err`;
  const passwordId = `${idPrefix}-password`;
  const passwordErrId = `${idPrefix}-password-err`;
  const passwordRulesId = `${idPrefix}-password-rules`;
  const confirmId = `${idPrefix}-confirm-password`;
  const confirmErrId = `${idPrefix}-confirm-err`;
  const deviceId = `${idPrefix}-device-name`;
  const deviceErrId = `${idPrefix}-device-err`;
  const ackId = `${idPrefix}-ack-no-recovery`;
  const ackErrId = `${idPrefix}-ack-err`;
  const tokenId = `${idPrefix}-reset-token`;
  const tokenErrId = `${idPrefix}-reset-token-err`;

  const headerMeta =
    tab === "login"
      ? {
          icon: KeyRound,
          title: "登录云端同步账号",
          desc: "验证邮箱与主密码；访问令牌仅驻留内存，刷新令牌走 Keychain 绑定托管",
        }
      : tab === "register"
        ? {
            icon: UserPlus,
            title: "注册端到端加密账号",
            desc: "本机派生密钥封装 wrapped_data_key，服务端仅保存密文，无法读取账本",
          }
        : {
            icon: Lock,
            title: "忘记密码与重置说明",
            desc: "端到端加密无法找回历史云端密文；可核验一次性令牌或保留本机账本后新建账号",
          };
  const HeaderIcon = headerMeta.icon;

  const submitDisabled = submitting || (tab === "register" && !ackNoRecovery);
  const submitLabel = submitting
    ? busyLabel
    : tab === "login"
      ? "登录"
      : tab === "register"
        ? "创建加密账号"
        : resetToken.trim()
          ? "核验一次性令牌"
          : "查看重置路径";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={submitting || hasUserInput}
        data-testid="auth-dialog"
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-[env(safe-area-inset-bottom)]"
        onEscapeKeyDown={(event) => {
          if (submittingRef.current) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) {
              target.focus({ preventScroll: true });
            } else {
              const fallback =
                document.querySelector<HTMLElement>('[data-testid="sync-check-btn"]') ??
                document.querySelector<HTMLElement>('[data-testid="sync-relogin-btn"]') ??
                document.getElementById("main");
              fallback?.focus({ preventScroll: true });
            }
          }, 0);
        }}
      >
        <DialogHeader className="shrink-0 flex-row items-center gap-3 border-b border-border px-6 py-4 pr-12">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/40 text-foreground">
            <HeaderIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-base font-semibold text-foreground">
              {headerMeta.title}
            </DialogTitle>
            <DialogDescription className="text-xs leading-5 text-muted-foreground">
              {headerMeta.desc}
            </DialogDescription>
          </div>
        </DialogHeader>

        {/* 三表单切换 Tab 栏（支持 ←/→/Home/End 键盘导航） */}
        <div
          role="tablist"
          aria-label="账号认证方式"
          data-testid="auth-dialog-tablist"
          className="grid shrink-0 grid-cols-3 border-b border-border bg-muted/25 px-6"
        >
          {TABS.map((item, idx) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[item.id] = el;
                }}
                type="button"
                role="tab"
                id={`auth-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`auth-panel-${item.id}`}
                tabIndex={active ? 0 : -1}
                disabled={submitting}
                data-testid={`auth-tab-${item.id}`}
                onClick={() => switchTab(item.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={cn(
                  "-mb-px flex min-h-10 items-center justify-center border-b-2 text-sm transition-colors disabled:opacity-50",
                  active
                    ? "border-ring font-semibold text-foreground"
                    : "border-transparent font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <form
          id={`${idPrefix}-auth-form`}
          onSubmit={handleSubmit}
          onKeyDown={handleFormKeyDown}
          noValidate
          aria-busy={submitting}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div
            role="tabpanel"
            id={`auth-panel-${tab}`}
            aria-labelledby={`auth-tab-${tab}`}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4"
          >
            {/* 表单级错误横幅 */}
            {formError && (
              <div
                role="alert"
                data-testid="auth-form-error"
                className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3 py-2.5 text-xs leading-5 text-negative"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}

            {/* 表单级说明/成功提示 */}
            {formNotice && (
              <div
                role="status"
                aria-live="polite"
                data-testid="auth-form-notice"
                className={cn(
                  "flex flex-col gap-1 rounded-lg border px-3 py-2.5 text-xs leading-5",
                  formNotice.tone === "positive"
                    ? "border-positive/35 bg-positive-bg text-positive"
                    : formNotice.tone === "warning"
                      ? "border-warning/40 bg-warning-bg text-warning"
                      : "border-border bg-muted/40 text-foreground",
                )}
              >
                <span className="flex items-center gap-1.5 font-semibold">
                  {formNotice.tone === "positive" ? (
                    <CircleCheck className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  {formNotice.title}
                </span>
                <p className="text-xs leading-5 text-muted-foreground">{formNotice.detail}</p>
              </div>
            )}

            {/* 忘记密码页顶部：端到端加密不可恢复事实披露（提交后由具体结果/路径说明接管，避免双框叠压） */}
            {tab === "forgot" && !formNotice && (
              <div
                role="note"
                data-testid="auth-forgot-e2e-warning"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs leading-5 text-warning"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <div className="flex flex-col gap-1">
                  <span className="font-semibold">端到端加密：忘记主密码无法恢复云端密文</span>
                  <span className="text-xs leading-5 text-foreground">
                    服务端仅保存由主密码加密的 <span className="font-mono">wrapped_data_key</span> 与账本密文。若遗忘主密码，历史云端数据无法解密；但你本机 SQLite 账本仍可离线查看、记账与导出备份。
                  </span>
                </div>
              </div>
            )}

            {/* 字段 1：邮箱（三个表单共享） */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={emailId} className="text-xs font-medium text-foreground">
                邮箱地址
              </label>
              <Input
                ref={emailRef}
                id={emailId}
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="owner@yunshu.app"
                value={email}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? emailErrId : undefined}
                data-testid="auth-email-input"
                onChange={(e) => {
                  setEmail(e.target.value);
                  clearErrorFor("email");
                }}
              />
              {fieldErrors.email && (
                <p
                  id={emailErrId}
                  role="alert"
                  data-testid="auth-email-error"
                  className="text-xs leading-5 text-negative"
                >
                  {fieldErrors.email}
                </p>
              )}
            </div>

            {/* 字段 2：主密码（登录 & 注册） */}
            {(tab === "login" || tab === "register") && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={passwordId} className="text-xs font-medium text-foreground">
                    {tab === "register" ? "设置主密码" : "主密码"}
                  </label>
                  {tab === "login" && (
                    <button
                      type="button"
                      disabled={submitting}
                      data-testid="auth-goto-forgot"
                      onClick={() => switchTab("forgot")}
                      className="rounded-sm text-xs font-medium text-info-text hover:underline disabled:opacity-50 max-md:-mr-1.5 max-md:min-h-9 max-md:px-1.5"
                    >
                      忘记密码？
                    </button>
                  )}
                </div>
                <div className="relative flex items-center">
                  <Input
                    ref={passwordRef}
                    id={passwordId}
                    type={showPassword ? "text" : "password"}
                    autoComplete={tab === "register" ? "new-password" : "current-password"}
                    placeholder={tab === "register" ? "至少 10 个字符，推荐使用随机词组" : "请输入主密码"}
                    value={password}
                    disabled={submitting}
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={
                      [
                        fieldErrors.password ? passwordErrId : null,
                        tab === "register" ? passwordRulesId : null,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    data-testid="auth-password-input"
                    className="pr-10"
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearErrorFor("password");
                    }}
                  />
                  <button
                    type="button"
                    disabled={submitting}
                    aria-label={showPassword ? "隐藏主密码" : "显示主密码"}
                    aria-pressed={showPassword}
                    data-testid="auth-toggle-password"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    {showPassword ? (
                      <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p
                    id={passwordErrId}
                    role="alert"
                    data-testid="auth-password-error"
                    className="text-xs leading-5 text-negative"
                  >
                    {fieldErrors.password}
                  </p>
                )}

                {/* 注册密码实时规则核对（纯灰阶 + 语义色，零渐变） */}
                {tab === "register" && (
                  <ul
                    id={passwordRulesId}
                    data-testid="auth-password-rules"
                    className="mt-1 grid grid-cols-1 gap-1 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs"
                  >
                    {passwordRules.map((rule) => (
                      <li
                        key={rule.id}
                        className={cn(
                          "num flex items-center gap-1.5",
                          password.length === 0
                            ? "text-muted-foreground"
                            : rule.passed
                              ? "text-positive"
                              : "text-muted-foreground",
                        )}
                      >
                        <Check
                          className={cn(
                            "size-3.5 shrink-0",
                            password.length > 0 && rule.passed ? "opacity-100" : "opacity-35",
                          )}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <span>{rule.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* 字段 3：确认主密码（仅注册） */}
            {tab === "register" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={confirmId} className="text-xs font-medium text-foreground">
                  确认主密码
                </label>
                <div className="relative flex items-center">
                  <Input
                    ref={confirmPasswordRef}
                    id={confirmId}
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="请再次输入主密码"
                    value={confirmPassword}
                    disabled={submitting}
                    aria-invalid={Boolean(fieldErrors.confirmPassword)}
                    aria-describedby={fieldErrors.confirmPassword ? confirmErrId : undefined}
                    data-testid="auth-confirm-password-input"
                    className="pr-10"
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      clearErrorFor("confirmPassword");
                    }}
                  />
                  <button
                    type="button"
                    disabled={submitting}
                    aria-label={showConfirmPassword ? "隐藏确认密码" : "显示确认密码"}
                    aria-pressed={showConfirmPassword}
                    data-testid="auth-toggle-confirm-password"
                    onClick={() => setShowConfirmPassword((v) => !v)}
                    className="absolute right-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.confirmPassword && (
                  <p
                    id={confirmErrId}
                    role="alert"
                    data-testid="auth-confirm-password-error"
                    className="text-xs leading-5 text-negative"
                  >
                    {fieldErrors.confirmPassword}
                  </p>
                )}
              </div>
            )}

            {/* 字段 4：设备名称（登录 & 注册） */}
            {(tab === "login" || tab === "register") && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={deviceId} className="text-xs font-medium text-foreground">
                  设备名称（用于多设备会话识别）
                </label>
                <Input
                  ref={deviceNameRef}
                  id={deviceId}
                  type="text"
                  placeholder={defaultDevice.deviceName}
                  value={deviceName}
                  disabled={submitting}
                  aria-invalid={Boolean(fieldErrors.deviceName)}
                  aria-describedby={fieldErrors.deviceName ? deviceErrId : undefined}
                  data-testid="auth-device-name-input"
                  onChange={(e) => {
                    setDeviceName(e.target.value);
                    clearErrorFor("deviceName");
                  }}
                />
                {fieldErrors.deviceName && (
                  <p
                    id={deviceErrId}
                    role="alert"
                    data-testid="auth-device-name-error"
                    className="text-xs leading-5 text-negative"
                  >
                    {fieldErrors.deviceName}
                  </p>
                )}
              </div>
            )}

            {/* 强制确认勾选（仅注册：端到端加密不可恢复代价） */}
            {tab === "register" && (
              <div className="flex flex-col gap-1.5">
                <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs leading-5 text-warning">
                  <p className="flex items-center gap-1.5 font-semibold">
                    <ShieldAlert className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    端到端加密的代价
                  </p>
                  <p className="mt-1 text-xs leading-5 text-foreground">
                    你的账本密钥由主密码在本地加密后上传，云端永远拿不到明文密钥。如果你忘记主密码，任何人都无法替你找回云端数据。
                  </p>
                </div>

                <label
                  htmlFor={ackId}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs leading-5 transition-colors",
                    fieldErrors.ackNoRecovery
                      ? "border-negative bg-negative-bg/60"
                      : ackNoRecovery
                        ? "border-ring bg-muted/30"
                        : "border-border bg-background hover:bg-muted/30",
                  )}
                >
                  <input
                    ref={ackCheckboxRef}
                    id={ackId}
                    type="checkbox"
                    checked={ackNoRecovery}
                    disabled={submitting}
                    aria-invalid={Boolean(fieldErrors.ackNoRecovery)}
                    aria-describedby={fieldErrors.ackNoRecovery ? ackErrId : undefined}
                    data-testid="auth-register-ack-no-recovery"
                    onChange={(e) => {
                      setAckNoRecovery(e.target.checked);
                      clearErrorFor("ackNoRecovery");
                    }}
                    className="mt-0.5 size-4 shrink-0 rounded border-input accent-[var(--series-accent)]"
                  />
                  <span className="text-foreground">
                    我已知晓：<strong className="font-semibold">忘记密码无法恢复数据</strong>，并会自行妥善保管主密码
                  </span>
                </label>

                {fieldErrors.ackNoRecovery && (
                  <p
                    id={ackErrId}
                    role="alert"
                    data-testid="auth-ack-error"
                    className="text-xs leading-5 text-negative"
                  >
                    {fieldErrors.ackNoRecovery}
                  </p>
                )}
              </div>
            )}

            {/* 忘记密码：一次性重置令牌输入（对接 POST /v1/auth/email-tokens/consume） */}
            {tab === "forgot" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={tokenId} className="text-xs font-medium text-foreground">
                  一次性重置令牌（可选，服务端签发）
                </label>
                <Input
                  ref={resetTokenRef}
                  id={tokenId}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="ys_et_...（若无令牌可留空查看本机恢复路径）"
                  value={resetToken}
                  disabled={submitting}
                  aria-invalid={Boolean(fieldErrors.token)}
                  aria-describedby={fieldErrors.token ? tokenErrId : undefined}
                  data-testid="auth-reset-token-input"
                  className="font-mono text-xs"
                  onChange={(e) => {
                    setResetToken(e.target.value);
                    clearErrorFor("token");
                  }}
                />
                {fieldErrors.token && (
                  <p
                    id={tokenErrId}
                    role="alert"
                    data-testid="auth-reset-token-error"
                    className="text-xs leading-5 text-negative"
                  >
                    {fieldErrors.token}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
                  <span>记得旧密码？</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => switchTab("login")}
                      className="rounded-sm font-medium text-info-text hover:underline disabled:opacity-50 max-md:min-h-9 max-md:px-1.5"
                    >
                      返回登录
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => switchTab("register")}
                      className="rounded-sm font-medium text-info-text hover:underline disabled:opacity-50 max-md:min-h-9 max-md:px-1.5"
                    >
                      注册新账号
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              data-testid="auth-cancel-btn"
              onClick={handleClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitDisabled}
              aria-busy={submitting}
              data-testid="auth-submit-btn"
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>

        {/* 常驻读屏异步播报区 */}
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {liveMessage}
        </div>
      </DialogContent>
    </Dialog>
  );
}
