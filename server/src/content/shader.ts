import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "../context.ts";
import { fail } from "../errors.ts";
import { runToEnd } from "../procs.ts";

export interface ShaderError {
  line: number;
  message: string;
  /** Set when the error is in an included file. */
  file?: string;
}

/** Compiles a shader in a headless Godot (the dummy renderer still runs the shader compiler). */
const RUNNER = `extends SceneTree


func _initialize() -> void:
	var path: String = OS.get_environment("GODOT_MCP_SHADER")
	var shader: Shader = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE) as Shader
	if shader == null:
		printerr("@@MCP-NOLOAD")
	else:
		var names: PackedStringArray = []
		for info: Dictionary in shader.get_shader_uniform_list():
			names.append(str(info.name))
		print("@@MCP-UNIFORMS " + JSON.stringify(names))
	print("@@MCP-END")
	quit()
`;

export const SHADER_TYPES = ["canvas_item", "spatial", "particles", "sky", "fog"] as const;

export function shaderTemplate(type: string): string {
  const body: Record<string, string> = {
    canvas_item: "void fragment() {\n\tCOLOR = texture(TEXTURE, UV);\n}\n",
    spatial: "void fragment() {\n\tALBEDO = vec3(1.0);\n}\n",
    particles: "void start() {\n}\n\nvoid process() {\n}\n",
    sky: "void sky() {\n\tCOLOR = vec3(0.4, 0.6, 1.0);\n}\n",
    fog: "void fog() {\n\tDENSITY = 1.0;\n}\n",
  };
  return `shader_type ${type};\n\n${body[type]}`;
}

/** Compiles `resPath` and returns the first compile error (Godot stops at the first one). */
export async function validateShader(
  ctx: Ctx,
  resPath: string,
): Promise<{ ok: boolean; errors?: ShaderError[]; uniforms?: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "godot-mcp-shader-"));
  try {
    const script = join(dir, "check_shader.gd");
    writeFileSync(script, RUNNER);
    const run = await runToEnd(
      ctx.godotBin(),
      ["--headless", "--path", ctx.project.root, "--audio-driver", "Dummy", "-s", script],
      {
        cwd: ctx.project.root,
        env: { ...process.env, GODOT_MCP_SHADER: resPath, GODOT_MCP_WORKER: "1" },
        timeoutMs: 120000,
      },
    );
    const output = `${run.stdout}\n${run.stderr}`;
    if (run.timedOut || !output.includes("@@MCP-END")) {
      fail(`The shader check did not finish (exit ${run.code}); run godot_validate on the project for details.`);
    }
    if (output.includes("@@MCP-NOLOAD")) fail(`${resPath} does not load as a Shader; check the path and extension.`);
    const errors = parseShaderErrors(output, resPath);
    if (errors.length) return { ok: false, errors };
    const uniforms = /@@MCP-UNIFORMS (.*)/.exec(output)?.[1];
    return { ok: true, uniforms: uniforms ? (JSON.parse(uniforms) as string[]) : [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Maps Godot's shader compiler output to errors with line numbers. Exported for unit tests. */
export function parseShaderErrors(output: string, mainPath: string): ShaderError[] {
  const errors: ShaderError[] = [];
  let file = mainPath;
  let marked: number | undefined;
  const lines = output.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const include = /^--Include Shader\s+"?([^"]+?)"?\s*--$/.exec(line);
    if (include) file = include[1]!;
    if (/^--Main Shader--$/.test(line)) file = mainPath;
    const mark = /^E\s*(\d+)->/.exec(line);
    if (mark) marked = Number(mark[1]);
    const err = /^SHADER ERROR:\s*(.+)$/.exec(line);
    if (!err) continue;
    const at = lines[i + 1] ?? "";
    const pos = /\((res:\/\/[^:)]+)?:(\d+)\)/.exec(at);
    const where = pos?.[1] ?? file;
    errors.push({
      line: Number(pos?.[2] ?? marked ?? 1),
      message: err[1]!,
      ...(where !== mainPath ? { file: where } : {}),
    });
    marked = undefined;
  }
  return errors;
}
