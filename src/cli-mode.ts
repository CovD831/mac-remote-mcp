import { loadOrInitConfig, loadPolicy, readAdminToken, readAudit, updatePolicy } from "./config.js";
import { OAuthStore } from "./oauth.js";

async function main(): Promise<void> {
  const arg = (process.argv[2] || "status").toLowerCase();
  const config = loadOrInitConfig();
  const adminBase = `http://127.0.0.1:${config.adminPort}`;

  const tryAdminPost = async (path: string, body?: unknown): Promise<unknown | null> => {
    try {
      const token = readAdminToken();
      const res = await fetch(`${adminBase}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-Admin-Token": token } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        throw new Error(`Admin HTTP ${res.status}: ${await res.text()}`);
      }
      return await res.json();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("ECONNREFUSED") || msg.includes("fetch failed")) {
        return null;
      }
      throw err;
    }
  };

  if (arg === "strict" || arg === "auto" || arg === "turbo") {
    const live = await tryAdminPost("/api/policy", { approvalMode: arg });
    const policy = live ? (live as { policy: ReturnType<typeof loadPolicy> }).policy : updatePolicy({ approvalMode: arg });
    console.log(`Approval mode switched to: ${policy.approvalMode.toUpperCase()} (${live ? "live admin" : "policy.json"})`);
    return;
  }

  if (arg === "pause" || arg === "resume") {
    const paused = arg === "pause";
    const live = await tryAdminPost("/api/policy", { paused });
    const policy = live ? (live as { policy: ReturnType<typeof loadPolicy> }).policy : updatePolicy({ paused });
    console.log(`Server is now ${policy.paused ? "PAUSED" : "ACTIVE"} (${live ? "live admin" : "policy.json"})`);
    return;
  }

  if (arg === "revoke") {
    const live = await tryAdminPost("/api/tokens/revoke-all");
    if (live) {
      console.log(`Revoked all tokens via live admin:`, live);
    } else {
      const store = new OAuthStore(config);
      const count = store.revokeAllTokens();
      console.log(`Revoked ${count} token(s) in oauth-store.json`);
    }
    return;
  }

  if (arg === "status") {
    const policy = loadPolicy();
    const store = new OAuthStore(config);
    const stats = store.getStats();
    const recent = readAudit(5);
    console.log(JSON.stringify({ policy, oauth: stats, recentAudit: recent }, null, 2));
    return;
  }

  console.error("Usage: npm run mode -- <strict|auto|turbo|pause|resume|status|revoke>");
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
