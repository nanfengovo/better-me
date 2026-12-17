// GUI clients may start in an unrelated directory. Resolve tsx and the CLI
// beside this entry point, without consulting the client's tsconfig or pnpm.
import { tsImport } from "tsx/esm/api";

// Settings supplies explicit flags. An unrelated client's inherited CLI
// defaults must not share additional files, enable writes or reveal contacts.
delete process.env.BETTERME_RESUME_FILE;
delete process.env.BETTERME_OPPORTUNITIES_FILE;
delete process.env.BETTERME_DRAFTS_DIR;
delete process.env.BETTERME_MCP_INCLUDE_CONTACT;

await tsImport("../src/career-mcp/local-cli.ts", { parentURL: import.meta.url, tsconfig: false });
