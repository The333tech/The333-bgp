import { useState } from "react";
import { motion } from "motion/react";
import { NetworkGlyph } from "../components/NetworkGlyph";
import { IconX } from "@tabler/icons-react";
import { Brand } from "../components/Brand";

export function LoginScreen({
  onLogin,
  error
}: {
  onLogin: (password: string) => Promise<boolean>;
  error: string | null;
}) {
  const [password, setPassword] = useState("");
  const [showRecovery, setShowRecovery] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  return (
    <main className="sign-in">
      <motion.div
        className="login-card"
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.38 }}
      >
        <Brand />
        <div className="login-device"><NetworkGlyph kind="core" /></div>
        <h1>Вход в портал</h1>
        <p>Администратор The333-BGP</p>

        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (submitting) return;
            setSubmitting(true);
            try {
              if (await onLogin(password)) setPassword("");
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <div className="field">
            <label htmlFor="portal-password">Пароль портала</label>
            <input id="portal-password"
              type="password"
              value={password}
              autoComplete="current-password"
              disabled={submitting}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          {error && <div className="error-box">{error}</div>}

          <button className="primary-button" type="submit" style={{ width: "100%" }} disabled={submitting || !password}>
            {submitting ? "Проверка..." : "Подключиться"}
          </button>
        </form>

        <div className="footer-note">
          <button className="inline-link-button" type="button" onClick={() => setShowRecovery(true)}>
            Забыли пароль? Показать команды
          </button>
        </div>
      </motion.div>

      {showRecovery && (
        <motion.div
          className="modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          onClick={() => setShowRecovery(false)}
        >
          <motion.div
            className="password-recovery-modal"
            initial={{ opacity: 0, y: 18, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.18 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="panel-title">
              <div>
                <h2>Восстановление пароля</h2>
                <div className="panel-subtitle">Команды выполняются на VM по SSH.</div>
              </div>
              <button type="button" className="icon-button" aria-label="Закрыть восстановление доступа" title="Закрыть" onClick={() => setShowRecovery(false)}><IconX size={18} /></button>
            </div>
            <pre className="code-snippet">{`cd /opt/the333-bgp
./scripts/the333bgp.sh set-password`}</pre>
            <div className="footer-note">
              Команда создаст backup `.env`, запишет новый hash пароля и перезапустит только backend.
              GoBGP core при этом не перезапускается.
            </div>
          </motion.div>
        </motion.div>
      )}
    </main>
  );
}
