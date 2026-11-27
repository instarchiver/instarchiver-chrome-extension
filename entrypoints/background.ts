import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { API_BASE_URL, SITE_ORIGIN, SITE_URL } from "@/lib/config";
import { createSessionManager } from "@/lib/auth/session";
import { authSessionStorage, pendingAuthStorage } from "@/lib/auth/storage";
import { isAuthMessage } from "@/lib/auth/types";

export default defineBackground(() => {
  const sessionManager = createSessionManager({
    sessionStorage: authSessionStorage,
    pendingStorage: pendingAuthStorage,
    createTab: (url) => browser.tabs.create({ url }),
    runtimeId: browser.runtime.id,
    siteUrl: SITE_URL,
    siteOrigin: SITE_ORIGIN,
    apiBaseUrl: API_BASE_URL,
  });

  // Register listeners synchronously at top level so MV3 wakeups never miss events.
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isAuthMessage(message)) {
      return;
    }

    const handle = async () => {
      if (message.type === "AUTH_CALLBACK") {
        return sessionManager.completeLogin(
          { state: message.state, tokens: message.tokens },
          sender
        );
      }

      if (sender.id !== browser.runtime.id || sender.tab) {
        return { ok: false, error: "Unauthorized sender." };
      }

      switch (message.type) {
        case "AUTH_START_LOGIN":
          return sessionManager.startLogin();
        case "AUTH_SYNC_ME":
          return sessionManager.syncMe();
        case "AUTH_LOGOUT":
          return sessionManager.logout();
      }
    };

    handle()
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, error: "Unexpected background error." }));

    return true;
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void sessionManager.handleTabRemoved(tabId);
  });
});
