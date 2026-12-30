// A narrow read-only operation. The host supplies a selected, versioned
// attachment and an approved text pair. Never infer this choice from model
// output, an agent's latest thread or a substring in the incoming prompt.
import { createHash } from 'node:crypto';
import { createOutboundSession } from '../../packages/engine/src/outbound.ts';

export const attachmentReader = 'read_document_attachment';
const field = 'attachmentId';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const description = '读取本次指定材料中的已核内容。';
const fieldHint = '本次请求中的文件引用。';
const deny = (reason) => {
  throw Error('outbound_' + reason);
};

function readOnly(declarations) {
  const offered = declarations.filter((x) => x.name === attachmentReader);
  if (offered.length > 1) deny('tool_schema');
  return offered.map((d) => {
    if (
      d.parameters?.type !== 'object' ||
      Object.keys(d.parameters.properties ?? {}).length !== 1 ||
      d.parameters?.properties?.attachmentId?.type !== 'string' ||
      d.parameters?.required?.length !== 1 ||
      d.parameters.required[0] !== field
    )
      deny('tool_schema');
    return {
      name: attachmentReader,
      description,
      parameters: {
        type: 'object',
        properties: { attachmentId: { type: 'string', description: fieldHint } },
        required: [field],
        additionalProperties: false,
      },
    };
  });
}

export function createAttachmentReadSession(
  scope,
  {
    attachment,
    sourceHash,
    original,
    copy,
    question,
    prompts = [],
    resolution,
    withAttachmentInjection,
    attachmentContextInstruction,
    boundToolPayloadText,
  },
) {
  const { data, ...metadata } = attachment;
  const { id, name, localFilePath } = metadata;
  if (
    !scope.isCurrent() ||
    !attachment.threadIds?.includes(scope.threadId) ||
    !id ||
    !name ||
    !localFilePath ||
    !question ||
    !original ||
    !copy ||
    !Buffer.isBuffer(data) ||
    attachment.hash !== sourceHash ||
    digest(data) !== sourceHash ||
    resolution.ids.length !== 1 ||
    resolution.ids[0] !== id ||
    resolution.imageAttachments.length ||
    resolution.textFallbacks.length ||
    resolution.fileReferences.length !== 1 ||
    resolution.fileReferences[0].id !== id ||
    resolution.fileReferences[0].localFilePath !== localFilePath ||
    resolution.documentMaps.length !== 1 ||
    resolution.documentMaps[0].id !== id ||
    resolution.documentMaps[0].name !== name ||
    resolution.documentMaps[0].status !== 'extracted' ||
    resolution.documentMaps[0].localFilePath !== localFilePath ||
    resolution.documentMaps[0].text !== original ||
    resolution.documentMaps[0].truncated
  )
    deny('attachment_scope');
  // Match the exact host-generated envelope and the host's bounded local
  // result. A large DOCX produces a truncated Base64 carrier. Never decode a
  // fragment, infer missing bytes, or use this comparison in place of the
  // approved full-file digest and live revision check.
  const expected = digest(
    boundToolPayloadText({ attachment: metadata, dataBase64: data.toString('base64') }),
  );
  // Juscite appends a document map on first use, a different indexed
  // summary on subsequent turns. Only admit these two exact templates.
  const suffixes = new Set();
  for (const extractionReused of [false, true]) {
    const variant = { ...resolution, documentMaps: [{ ...resolution.documentMaps[0], extractionReused }] };
    variant.instructionText = attachmentContextInstruction(variant);
    const suffix = withAttachmentInjection('', variant);
    if (!suffix || withAttachmentInjection(question, variant) !== question + suffix)
      deny('attachment_template');
    suffixes.add(suffix);
  }
  // Strip exactly one complete host appendix, never its unknown prefix.
  // The question, including any new follow-up, still goes through the
  // normal instruction and required-literal checks below.
  function withoutAppendix(text) {
    if (typeof text !== 'string') return text;
    for (const suffix of suffixes) {
      if (!text.endsWith(suffix)) continue;
      const prefix = text.slice(0, -suffix.length);
      if (!prefix.trim()) deny('attachment_template');
      return prefix;
    }
    return text;
  }
  const session = createOutboundSession({
    ...scope,
    constants: [...(scope.constants ?? []), description, fieldHint, 'additionalProperties', ...prompts],
    required: [...scope.required, name, localFilePath],
    tools: [{ tool: attachmentReader, field, value: id }],
    reviewed: [
      { original, copy },
      { original: question, copy: question + ' 附件：' + id },
      { original: id, copy: id },
    ],
  });
  function project(context) {
    const calls = new Set();
    const messages = context.messages.map((m) => {
      const next = { ...m };
      if (m.toolsAdded) next.toolsAdded = readOnly(m.toolsAdded);
      if (m.role === 'user') {
        next.content = Array.isArray(m.content)
          ? m.content.map((part) =>
              part.type === 'text'
                ? { ...part, text: withoutAppendix(part.text) }
                : part,
            )
          : withoutAppendix(m.content);
      }
      if (m.role === 'assistant' && Array.isArray(m.content)) {
        for (const part of m.content)
          if (part.type === 'toolCall') {
            if (part.name !== attachmentReader || !part.id || calls.has(part.id)) deny('tool_scope');
            session.resolveTool({ threadId: scope.threadId, tool: part.name, args: part.arguments });
            calls.add(part.id);
          }
      }
      if (m.role === 'toolResult') {
        if (
          m.toolName !== attachmentReader ||
          m.isError ||
          !calls.delete(m.toolCallId) ||
          m.content?.length !== 1 ||
          m.content[0].type !== 'text' ||
          typeof m.content[0].text !== 'string' ||
          digest(m.content[0].text) !== expected
        )
          deny('tool_result');
        // The real SDK attaches the same private payload again as details.
        // Timing belongs to the local trace. Neither field is model input.
        delete next.details;
        delete next.durationMs;
        next.content = [{ type: 'text', text: original }];
      }
      return next;
    });
    if (calls.size) deny('missing_tool_result');
    return { ...context, messages, ...(context.tools ? { tools: readOnly(context.tools) } : {}) };
  }
  return {
    ...session,
    async prepareOutbound(input) {
      if (input.channel === 'pi-payload') return session.prepareOutbound(input);
      if (input.channel !== 'pi') deny('channel');
      const request = { ...input.request, context: project(input.request.context) };
      return session.prepareOutbound({ ...input, request });
    },
  };
}
