import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { promptFromSpec } from './lib/spec-to-prompt.js';

export const name = 'editforai';
export const inject = ['tools', 'workingDirectory'];

export const TOOL_NAME = 'editforai_spec_to_prompt';

const MAX_SPEC_BYTES = 4 * 1024 * 1024;

function argsError(message) {
  return new ToolArgsError([message]);
}

async function readSpecFile(ctx, exec, path) {
  let base = process.cwd();
  if (exec.agent) {
    try {
      base = ctx.workingDirectory.get(exec.agent.session) || base;
    } catch (_) {
      // Fall back to the Host process directory when no Session directory is available.
    }
  }
  const filePath = isAbsolute(path) ? path : resolve(base, path);
  let info;
  try {
    info = await stat(filePath);
  } catch (err) {
    throw argsError(`Cannot read the EditForAI spec file: ${err?.code || err?.message || 'file not found'}`);
  }
  if (!info.isFile()) throw argsError('The EditForAI spec path must point to a regular file.');
  if (info.size > MAX_SPEC_BYTES) {
    throw argsError(`The EditForAI spec is too large (${info.size} bytes); the limit is ${MAX_SPEC_BYTES} bytes.`);
  }
  let source;
  try {
    source = await readFile(filePath, { encoding: 'utf8', signal: exec.signal });
  } catch (err) {
    throw argsError(`Cannot read the EditForAI spec file: ${err?.code || err?.message || 'read failed'}`);
  }
  try {
    return JSON.parse(source);
  } catch (err) {
    throw argsError(`The EditForAI spec is not valid JSON: ${err.message}`);
  }
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: TOOL_NAME,
    host: 'independent',
    description:
      'Convert a spec.json exported by the EditForAI (also known as SnapSpec) Chrome extension into an implementation-ready Markdown prompt. '
      + 'Supports the editforai/v1 single-screenshot and editforai/v2 multi-screenshot schemas. '
      + 'Use this after an annotated screenshot has been exported as an AI bundle; pass the extracted spec.json path. '
      + 'The prompt is rebuilt locally and returned as text.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path to the exported spec.json, absolute or relative to the current session working directory.',
      },
      include_element: {
        type: 'boolean',
        description: 'Include captured DOM element details when the spec contains them. Defaults to true.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          schema: { type: 'string', required: true, enum: ['editforai/v1', 'editforai/v2'] },
          prompt: { type: 'string', required: true },
          captureCount: { type: 'integer', required: true },
          itemCount: { type: 'integer', required: true },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        let text = value.prompt;
        if (value.warnings.length) {
          text += '\n\n---\nEditForAI spec warnings:\n' + value.warnings.map((w) => `- ${w}`).join('\n') + '\n';
        }
        return [{ type: 'text', text }];
      },
    },
    async execute(args, exec) {
      if (!args.path || !args.path.trim()) throw argsError('The spec path must not be empty.');
      const spec = await readSpecFile(ctx, exec, args.path);
      try {
        return promptFromSpec(spec, { includeElement: args.include_element !== false });
      } catch (err) {
        throw argsError(err?.message || 'Could not build a prompt from this EditForAI spec.');
      }
    },
  }));
}
