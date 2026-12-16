import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowSquareOut,
  GoogleLogo,
  SignOut,
  User,
  WarningCircle,
} from "@phosphor-icons/react";
import { SITE_URL } from "@/lib/config";
import { normalizeAutoArchiveStories } from "@/lib/settings/auto-archive";
import { autoArchiveStoriesStorage } from "@/lib/settings/storage";
import { useExtensionAuth } from "./use-auth";

const PRIMARY_BUTTON =
  "flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait disabled:opacity-60";
const SECONDARY_BUTTON =
  "flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60";

function PopupAvatar({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-muted-foreground">
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <User size={20} aria-hidden="true" />
      )}
    </div>
  );
}

export default function App() {
  const {
    user,
    isHydrating,
    isStartingLogin,
    isSyncing,
    error,
    sessionExpired,
    login,
    logout,
    retrySync,
  } = useExtensionAuth();

  const autoArchiveSwitchId = useId();
  const autoArchiveDescId = useId();
  const [autoArchiveStories, setAutoArchiveStories] = useState<boolean | null>(null);
  const savingAutoArchiveRef = useRef(false);

  useEffect(() => {
    let active = true;
    let hydrated = false;

    const unwatch = autoArchiveStoriesStorage.watch((next) => {
      if (!active) return;
      hydrated = true;
      setAutoArchiveStories(normalizeAutoArchiveStories(next));
    });

    autoArchiveStoriesStorage
      .getValue()
      .catch(() => true)
      .then((value) => {
        if (!active || hydrated) return;
        setAutoArchiveStories(normalizeAutoArchiveStories(value));
      });

    return () => {
      active = false;
      unwatch();
    };
  }, []);

  async function toggleAutoArchiveStories() {
    if (autoArchiveStories === null || savingAutoArchiveRef.current) return;
    const next = !autoArchiveStories;
    savingAutoArchiveRef.current = true;
    try {
      await autoArchiveStoriesStorage.setValue(next);
      setAutoArchiveStories(next);
    } catch {
      // Keep displayed state aligned with storage if persistence fails.
    } finally {
      savingAutoArchiveRef.current = false;
    }
  }

  const displayName = user ? user.name || user.username : "";

  return (
    <div className="w-[320px] bg-background text-foreground">
      <header className="flex h-12 items-center justify-between border-b border-border px-4">
        <a
          href={SITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 rounded-md text-sm font-semibold tracking-tight text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <img
            src="/icon/128.png"
            alt=""
            width={24}
            height={24}
            className="h-6 w-6 shrink-0 object-contain"
            aria-hidden="true"
          />
          <span>Instarchiver</span>
        </a>
      </header>

      <main className="p-4">
        {isHydrating || autoArchiveStories === null ? (
          <div
            className="h-28 animate-pulse rounded-xl border border-border bg-muted motion-reduce:animate-none"
            role="status"
            aria-label="Loading account"
          />
        ) : user ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
              <PopupAvatar
                key={user.photo_url}
                src={user.photo_url}
                alt={displayName}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">
                  {displayName}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {user.email || `@${user.username}`}
                </p>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-xl border border-dashed border-border bg-card p-3"
              >
                <div className="flex items-start gap-2 text-xs text-destructive">
                  <WarningCircle
                    size={16}
                    className="mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void retrySync()}
                  disabled={isSyncing}
                  className={SECONDARY_BUTTON}
                >
                  <ArrowClockwise size={16} aria-hidden="true" />
                  {isSyncing ? "Checking..." : "Retry"}
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
              <div className="min-w-0 flex-1">
                <label
                  htmlFor={autoArchiveSwitchId}
                  className="block cursor-pointer text-sm font-medium text-foreground"
                >
                  Auto-archive stories
                </label>
                <p id={autoArchiveDescId} className="text-xs text-muted-foreground">
                  Save stories automatically while viewing
                </p>
              </div>
              <button
                id={autoArchiveSwitchId}
                type="button"
                role="switch"
                aria-checked={autoArchiveStories}
                aria-describedby={autoArchiveDescId}
                onClick={() => void toggleAutoArchiveStories()}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none ${
                  autoArchiveStories ? "bg-accent" : "bg-input"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`block h-5 w-5 rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none ${
                    autoArchiveStories ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <a
              href={SITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={SECONDARY_BUTTON}
            >
              <ArrowSquareOut size={16} aria-hidden="true" />
              Open Instarchiver
            </a>

            <button
              type="button"
              onClick={() => void logout()}
              className={SECONDARY_BUTTON}
            >
              <SignOut size={16} aria-hidden="true" />
              Log out
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="rounded-xl border border-border bg-card p-4">
              <p className="text-sm leading-relaxed text-muted-foreground">
                Sign in with your Google account to connect this extension to
                Instarchiver.
              </p>

              {(sessionExpired || error) && (
                <p role="alert" className="mt-3 text-xs text-destructive">
                  {error ?? "Your session expired. Please sign in again."}
                </p>
              )}

              <button
                type="button"
                onClick={() => void login()}
                disabled={isStartingLogin}
                className={`${PRIMARY_BUTTON} mt-4`}
              >
                <GoogleLogo size={16} weight="bold" aria-hidden="true" />
                {isStartingLogin ? "Opening sign-in..." : "Sign in with Google"}
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
