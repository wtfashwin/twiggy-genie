"use client";

import { useEffect, useState } from "react";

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

function Snippet({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between">
        <h3 className="text-[13px] font-medium text-stone-800">{title}</h3>
        <button
          className="text-xs text-orange-700 hover:underline"
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 font-mono text-[12px] leading-relaxed text-stone-100">{code}</pre>
    </div>
  );
}

export default function ConnectPage() {
  const { me } = useMe();
  const [tokens, setTokens] = useState<TokenRow[]>();
  const [label, setLabel] = useState("Claude Desktop");
  const [fresh, setFresh] = useState<string>();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const [origin, setOrigin] = useState("https://your-twiggy-host");

  useEffect(() => {
    if (!me) return;
    let live = true;
    api<{ tokens: TokenRow[] }>("/api/tokens").then((r) => live && setTokens(r.tokens), () => undefined);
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
          <p className="mt-1 text-sm text-stone-600 text-pretty">
            Twiggy is an MCP server. Any MCP client (Claude Desktop, Cursor, Claude Code, MCP Inspector) can search, fill your cart and order for you, with
            the same diet, allergy and budget rules as Genie. Orders always need a preview and your explicit yes.
          </p>
        </div>

        <Card className="grid gap-4 p-5">
          <h2 className="font-medium">1. Create a token</h2>
          <form
            className="flex items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setError(undefined);
              try {
                const created = await api<{ token: string }>("/api/tokens", { method: "POST", body: { label } });
                setFresh(created.token);
                setVersion((v) => v + 1);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Could not create a token");
              }
            }}
          >
            <Field label="Label">
              <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
            </Field>
            <Button type="submit">Create token</Button>
          </form>
          {error && <ErrorNote>{error}</ErrorNote>}
          {fresh && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-600/20">
              Copy it now; it is shown only once.
              <code className="mt-2 block break-all rounded bg-white px-2 py-1.5 font-mono text-[12px] text-stone-900">{fresh}</code>
            </div>
          )}
          {active.length > 0 && (
            <ul className="divide-y divide-stone-100 text-sm">
              {active.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2">
                  <span className="flex-1">
                    {t.label} <code className="ml-1 font-mono text-xs text-stone-500">{t.prefix}…</code>
                  </span>
                  <Badge>{t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toLocaleDateString("en-IN")}` : "never used"}</Badge>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      await api(`/api/tokens/${t.id}`, { method: "DELETE" });
                      setVersion((v) => v + 1);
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
          <p className="-mt-3 text-sm text-stone-600">
            Endpoint <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[12px]">{url}</code> · Streamable HTTP · header{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[12px]">Authorization: Bearer &lt;token&gt;</code>
          </p>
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
          <Snippet title="MCP Inspector" code={`npx @modelcontextprotocol/inspector\n# Transport: Streamable HTTP · URL: ${url}\n# Header: Authorization = Bearer ${token}`} />
        </Card>
      </main>
    </>
  );
}
