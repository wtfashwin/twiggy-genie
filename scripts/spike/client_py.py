"""Compatibility probe: official MCP Python SDK client against our /mcp.

Works with the 2.x API (streamable_http_client + create_mcp_http_client)
and falls back to the 1.x API (streamablehttp_client with headers).

Usage: uv run --with mcp python scripts/spike/client_py.py <url> <token>
"""

import asyncio
import contextlib
import importlib.metadata
import sys

from mcp import ClientSession
import mcp.client.streamable_http as transport_module


@contextlib.asynccontextmanager
async def open_streams(url: str, token: str):
    headers = {"Authorization": f"Bearer {token}"}
    if hasattr(transport_module, "streamable_http_client"):
        http_client = transport_module.create_mcp_http_client(headers=headers)
        async with http_client:
            async with transport_module.streamable_http_client(url, http_client=http_client) as streams:
                yield streams[0], streams[1]
    else:
        async with transport_module.streamablehttp_client(url, headers=headers) as streams:
            yield streams[0], streams[1]


async def main(url: str, token: str) -> None:
    print("py sdk:", importlib.metadata.version("mcp"))
    async with open_streams(url, token) as (read, write):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            print("py protocol:", getattr(init, "protocolVersion", getattr(init, "protocol_version", "?")))
            print("py instructions:", (init.instructions or "")[:50])
            tools = await session.list_tools()
            print("py tools:", [(t.name, getattr(t, "outputSchema", getattr(t, "output_schema", None)) is not None) for t in tools.tools])
            result = await session.call_tool("ping", {"message": "hello from python"})
            structured = getattr(result, "structuredContent", getattr(result, "structured_content", None))
            print("py call:", structured, "isError:", getattr(result, "isError", getattr(result, "is_error", None)))


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2]))
