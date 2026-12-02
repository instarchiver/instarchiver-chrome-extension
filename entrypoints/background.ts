import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { API_BASE_URL, SITE_ORIGIN, SITE_URL } from "@/lib/config";
import { createSessionManager } from "@/lib/auth/session";
import {
  authSessionStorage,
  authStatusStorage,
  pendingAuthStorage,
} from "@/lib/auth/storage";
import { isAuthMessage } from "@/lib/auth/types";
import { isAuthorizedArchiveSender } from "@/lib/posts/archive";
import { isPostArchiveMessage, isStoryArchiveMessage } from "@/lib/posts/types";

export default defineBackground(() => {
  const sessionManager = createSessionManager({
    sessionStorage: authSessionStorage,
    statusStorage: authStatusStorage,
    pendingStorage: pendingAuthStorage,
    createTab: (url) => browser.tabs.create({ url }),
    runtimeId: browser.runtime.id,
    siteUrl: SITE_URL,
    siteOrigin: SITE_ORIGIN,
    apiBaseUrl: API_BASE_URL,
    keepAlive: () => browser.runtime.getPlatformInfo(),
  });

  // Backfill auth status for extensions already signed in before this update.
  void sessionManager.syncAuthStatus();

  browser.runtime.onInstalled.addListener(() => {
    void sessionManager.syncAuthStatus();
  });

  browser.runtime.onStartup.addListener(() => {
    void sessionManager.syncAuthStatus();
  });

  // Register listeners synchronously at top level so MV3 wakeups never miss events.
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      !isAuthMessage(message) &&
      !isPostArchiveMessage(message) &&
      !isStoryArchiveMessage(message)
    ) {
      return;
    }

    const handle = async () => {
      if (isPostArchiveMessage(message) || isStoryArchiveMessage(message)) {
        if (!isAuthorizedArchiveSender(sender, browser.runtime.id)) {
          return { ok: false, error: "Unauthorized sender." };
        }
        return isPostArchiveMessage(message)
          ? sessionManager.archivePost(message.url, message.raw)
          : sessionManager.archiveStory(message.raw);
      }

      if (message.type === "AUTH_GET_STATUS") {
        if (!isAuthorizedArchiveSender(sender, browser.runtime.id)) {
          return { authenticated: false, userId: null };
        }
        return sessionManager.getAuthStatus();
      }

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
