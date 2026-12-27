"use client";

import { useEffect, useState } from "react";

import { FALLBACK_ERRORS } from "@/components/form-errors";
import { api } from "@/components/api";
import { Nav } from "@/components/nav";
import { Badge, Button, Card, ErrorNote, Field, Input } from "@/components/ui";
import { useMe } from "@/components/use-me";

interface TokenRow {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

/** Copies text and says, for screen readers too, whether it worked. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <span className="flex items-center gap-2">
      <Button
        type="button"
        variant="secondary"
        className="min-w-11"
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("failed");
          }
          setTimeout(() => setState("idle"), 3000);
        }}
      >
        Copy
      </Button>
      <span role="status" className="text-base text-stone-700">
        {state === "copied" ? "Copied" : state === "failed" ? "Could not copy. Select the text and copy it by hand." : ""}
      </span>
    </span>
  );
}

function Snippet({ title, code }: { title: string; code: string }) {
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-medium text-stone-800">{title}</h3>
        <CopyButton text={code} label={`Copy ${title}`} />
      </div>
      <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 font-mono text-base leading-relaxed text-stone-100">{code}</pre>
    </div>
  );
}

export default function ConnectPage() {
  const { me } = useMe();
  const [tokens, setTokens] = useState<TokenRow[]>();
  const [label, setLabel] = useState("Claude Desktop");
  const [fresh, setFresh] = useState<string>();
  const [error, setError] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [revokeSeconds, setRevokeSeconds] = useState<number>();
  const [notice, setNotice] = useState<string>();
  const [version, setVersion] = useState(0);
  const [origin, setOrigin] = useState("https://your-twiggy-host");

  useEffect(() => {
    if (!me) return;
    let live = true;
    api<{ tokens: TokenRow[]; revoke_takes_effect_within_seconds?: number }>("/api/tokens").then(
      (r) => {
        if (!live) return;
        setLoadFailed(false);
        setTokens(r.tokens);
        setRevokeSeconds(r.revoke_takes_effect_within_seconds);
      },
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [me, version]);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOrigin(window.location.origin));
    return () => cancelAnimationFrame(id);
  }, []);

  const url = `${origin}/mcp`;
  const token = fresh ?? "twg_YOUR_TOKEN";
  const active = (tokens ?? []).filter((t) => !t.revokedAt);

  return (
    <>
      <Nav name={me?.account.name} />
      <main className="mx-auto grid w-full max-w-3xl gap-6 px-4 py-8">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Connect an AI assistant</h1>
          <p className="mt-1 text-base text-stone-700 text-pretty">
            Twiggy is an MCP server. Any MCP client (Claude Desktop, Cursor, Claude Code, MCP Inspector) can search, fill your cart and order for you, with
            the same diet, allergy and budget rules as Genie. Orders always need a preview and your explicit yes.
          </p>
        </div>

        <Card className="grid gap-4 p-5">
          <h2 className="font-medium">1. Create a token</h2>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setError(undefined);
              try {
                const created = await api<{ token: string }>("/api/tokens", { method: "POST", body: { label } });
                setFresh(created.token);
                setVersion((v) => v + 1);
              } catch (err) {
                setError(err instanceof Error ? err.message : FALLBACK_ERRORS.createToken);
              }
            }}
          >
            <Field label="Label" hint="Only a name for you, so you can tell your tokens apart.">
              <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
            </Field>
            <Button type="submit">Create token</Button>
          </form>
          {error && (
            <div role="alert">
              <ErrorNote>{error}</ErrorNote>
            </div>
          )}
          <div role="status">
            {fresh && (
              <div className="rounded-lg bg-amber-50 p-3 text-base text-amber-900 ring-1 ring-inset ring-amber-600/20">
                Token created. Copy it now; it is shown only once, and the snippets below stop showing it when you reload this page.
                <code className="mt-2 block break-all rounded bg-white px-2 py-1.5 font-mono text-base text-stone-900">{fresh}</code>
                <div className="mt-2">
                  <CopyButton text={fresh} label="Copy token" />
                </div>
              </div>
            )}
          </div>
          {loadFailed && (
            <div role="alert" className="grid gap-2">
              <ErrorNote>We could not load your tokens. Check your connection and try again.</ErrorNote>
              <Button type="button" variant="secondary" onClick={() => setVersion((v) => v + 1)}>
                Try again
              </Button>
            </div>
          )}
          {!loadFailed && !tokens && <p className="text-base text-stone-700">Loading tokens…</p>}
          {!loadFailed && tokens && active.length === 0 && <p className="text-base text-stone-700">No tokens yet.</p>}
          {revokeSeconds !== undefined && active.length > 0 && (
            <p className="text-base text-stone-700">Revoking a token stops any app using it within {revokeSeconds} seconds.</p>
          )}
          <p role="status" className="text-base text-stone-700">
            {notice}
          </p>
          {active.length > 0 && (
            <ul className="divide-y divide-stone-100 text-base">
              {active.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-3 py-2">
                  <span className="flex-1">
                    {t.label} <code className="ml-1 font-mono text-base text-stone-700">{t.prefix}…</code>
                  </span>
                  <Badge>{t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toLocaleDateString("en-IN")}` : "never used"}</Badge>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      setNotice(undefined);
                      setError(undefined);
                      try {
                        await api(`/api/tokens/${t.id}`, { method: "DELETE" });
                        setNotice(`Token ${t.label} revoked.`);
                        setVersion((v) => v + 1);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : FALLBACK_ERRORS.revokeToken);
                      }
                    }}
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="grid gap-5 p-5">
          <h2 className="font-medium">2. Add Twiggy to your client</h2>
          <p className="-mt-3 text-base text-stone-700">
            Endpoint <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-base">{url}</code> · Streamable HTTP · header{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-base">Authorization: Bearer &lt;token&gt;</code>
          </p>
          {!fresh && (
            <p className="rounded-lg bg-amber-50 p-3 text-base text-amber-900 ring-1 ring-inset ring-amber-600/20">
              Create a token first, then these snippets fill in. Until then they show <code className="font-mono">twg_YOUR_TOKEN</code>, which you must replace with
              your own token. The token is shown only once, so after a reload the snippets show the placeholder again.
            </p>
          )}
          <p className="text-base text-stone-700">The Claude Desktop setup needs Node.js installed, because it runs through npx.</p>
          <Snippet
            title="Claude Desktop (claude_desktop_config.json, via mcp-remote)"
            code={JSON.stringify(
              { mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${token}` } } } },
              null,
              2,
            )}
          />
          <Snippet title="Cursor (~/.cursor/mcp.json)" code={JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)} />
          <Snippet title="Claude Code" code={`claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${token}"`} />
          <Snippet title="MCP Inspector" code={`npx -y @modelcontextprotocol/inspector\n# Transport: Streamable HTTP · URL: ${url}\n# Header: Authorization = Bearer ${token}`} />
        </Card>
      </main>
    </>
  );
}
