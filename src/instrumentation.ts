/** Runs once when a server instance starts: invalid settings stop the boot with the variable names. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getConfig } = await import("./server/config");
    getConfig();
  }
}
