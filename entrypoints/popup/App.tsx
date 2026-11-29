import { useState, type FormEvent } from "react";
import {
  Archive,
  ArrowClockwise,
  ArrowSquareOut,
  CheckCircle,
  GoogleLogo,
  SignOut,
  User,
  WarningCircle,
} from "@phosphor-icons/react";
import { browser } from "wxt/browser";
import { SITE_URL } from "@/lib/config";
import type { ArchivePostResponse, ArchivedPostSummary } from "@/lib/posts/types";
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
    markSessionExpired,
  } = useExtensionAuth();

  const [postUrl, setPostUrl] = useState("");
  const [isArchiving, setIsArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string>();
  const [archivedResult, setArchivedResult] = useState<{
    created: boolean;
    post: ArchivedPostSummary;
  } | null>(null);

  async function handleArchiveSubmit(event: FormEvent) {
    event.preventDefault();
    if (isArchiving || !postUrl.trim()) return;

    setIsArchiving(true);
    setArchiveError(undefined);
    setArchivedResult(null);

    try {
      const response = (await browser.runtime.sendMessage({
        type: "POST_ARCHIVE",
        url: postUrl.trim(),
      })) as ArchivePostResponse | undefined;

      if (!response) {
        setArchiveError("Could not reach the background service.");
        return;
      }

      if (response.ok) {
        setArchivedResult({ created: response.created, post: response.post });
        setPostUrl("");
        return;
      }

      if (response.code === "SESSION_EXPIRED") {
        markSessionExpired(response.error);
        return;
      }

      setArchiveError(response.error);
    } catch {
      setArchiveError("Could not reach the background service.");
    } finally {
      setIsArchiving(false);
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
        {isHydrating ? (
          <div
            className="h-28 animate-pulse rounded-xl border border-border bg-muted motion-reduce:animate-none"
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

            <form
              onSubmit={(event) => void handleArchiveSubmit(event)}
              className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
            >
              <label
                htmlFor="instarchiver-post-url"
                className="text-xs font-medium text-foreground"
              >
                Archive post by URL
              </label>
              <input
                id="instarchiver-post-url"
                type="url"
                value={postUrl}
                onChange={(event) => {
                  setPostUrl(event.target.value);
                  if (archiveError) setArchiveError(undefined);
                }}
                placeholder="https://www.instagram.com/p/..."
                disabled={isArchiving}
                className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isArchiving || !postUrl.trim()}
                className={PRIMARY_BUTTON}
              >
                <Archive size={16} weight="bold" aria-hidden="true" />
                {isArchiving ? "Archiving..." : "Archive post"}
              </button>

              {archiveError && (
                <p role="alert" className="text-xs text-destructive">
                  {archiveError}
                </p>
              )}

              {archivedResult && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-muted px-2.5 py-2 text-xs text-foreground">
                  <span className="flex items-center gap-1.5 font-medium">
                    <CheckCircle
                      size={15}
                      weight="fill"
                      className="shrink-0 text-success"
                      aria-hidden="true"
                    />
                    {archivedResult.created ? "Archived" : "Already archived"}
                  </span>
                  <a
                    href={archivedResult.post.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    View
                    <ArrowSquareOut size={13} aria-hidden="true" />
                  </a>
                </div>
              )}
            </form>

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
