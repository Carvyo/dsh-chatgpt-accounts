import { requestImageHandleText } from '@deepseek-ai/dsh-llm';
import { abortable, assertNotAborted } from "../abort.js";
function failure(message, code = 'UNSUPPORTED_CONTENT') {
    return Object.assign(new Error(message), { code });
}
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Check the reference before passing it to the authoritative attachment store. */
function imageRef(value) {
    if (!record(value) || typeof value['attachmentId'] !== 'string' || !value['attachmentId']
        || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(value['mediaType']))
        || !['bytes', 'width', 'height'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) > 0)) {
        throw failure('ChatGPT image input requires a valid durable image attachment reference');
    }
    return value;
}
// 缩放截图的坐标系属于这次引用，不能按附件 ID 复用另一条消息的坐标。
function attachmentText(ref) {
    const space = ref.coordinateSpace;
    if (Number.isSafeInteger(space?.width) && space.width > 0
        && Number.isSafeInteger(space.height) && space.height > 0
        && (space.width !== ref.width || space.height !== ref.height)) {
        // 复用宿主的坐标换算说明。仅发送已验证的编号和尺寸，不引入本地文件名。
        return requestImageHandleText({ attachmentId: JSON.stringify(ref.attachmentId), coordinateSpace: space }, ref);
    }
    return `DSH image attachment ${JSON.stringify(ref.attachmentId)} (${ref.width}x${ref.height}).`;
}
function identity(ref) {
    return JSON.stringify([ref.attachmentId, ref.mediaType, ref.bytes, ref.width, ref.height]);
}
/**
 * Resolve both user images and tool-result images, including PTC/LCU output.
 * No paths, bearer URLs or inline file objects are interpreted here. The host
 * store owns decoding/digest verification. Missing bytes or unsupported content
 * fail the turn before inference instead of replacing the content with text.
 */
export async function prepareImages(request, options) {
    assertNotAborted(request.signal);
    // A persisted offload is a host decision about this exact occurrence. Never
    // resurrect its bytes during model/provider switching or session replay.
    request = { ...request, messages: request.messages.map(message => ({
            ...message,
            content: message.content.map((block) => {
                if (block.type !== 'image' || block['offloaded'] !== true)
                    return block;
                const ref = imageRef(block['attachment']);
                return { type: 'text', text: `[Image ${JSON.stringify(ref.attachmentId)} was offloaded by the harness to fit request image limits; its bytes are not included in this request.]` };
            }),
        })) };
    const refs = new Map();
    for (const message of request.messages) {
        for (const block of message.content) {
            if (block.type === 'file')
                throw failure('ChatGPT file attachments are not supported by this adapter');
            if (block.type !== 'image')
                continue;
            if (message.role !== 'user' && message.role !== 'tool') {
                throw failure('ChatGPT supports images only in user messages and tool results');
            }
            if (message.role === 'tool' && !message.toolCallId) {
                throw failure('ChatGPT image tool results require the originating tool call id');
            }
            const ref = imageRef(block['attachment']);
            const prior = refs.get(ref.attachmentId);
            if (prior !== undefined && identity(prior) !== identity(ref)) {
                throw failure('Conflicting image references share an attachment id', 'chatgpt_attachment_read_failed');
            }
            refs.set(ref.attachmentId, ref);
        }
    }
    if (refs.size === 0)
        return request;
    const model = await abortable(options.resolveModel(), request.signal);
    assertNotAborted(request.signal);
    if (model.inputModalities?.includes('image') !== true) {
        throw failure(`ChatGPT model "${request.model}" does not support image input`);
    }
    const attachments = options.resolveAttachments?.();
    if (!record(attachments) || typeof attachments['readImage'] !== 'function') {
        throw failure('ChatGPT image input requires the durable attachment service');
    }
    const reader = attachments;
    const urls = new Map();
    for (const ref of refs.values()) {
        assertNotAborted(request.signal);
        try {
            const stored = await abortable(reader.readImage(ref, request.signal), request.signal);
            assertNotAborted(request.signal);
            if (!stored || !(stored.data instanceof Uint8Array) || stored.data.byteLength !== ref.bytes
                || identity(imageRef(stored.ref)) !== identity(ref)) {
                throw failure('The attachment service returned bytes or metadata that do not match the image reference', 'chatgpt_attachment_read_failed');
            }
            urls.set(ref.attachmentId, `data:${ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`);
        }
        catch (error) {
            assertNotAborted(request.signal);
            if (error instanceof Error && 'code' in error && error.code === 'chatgpt_attachment_read_failed')
                throw error;
            throw failure('The durable image attachment could not be read or verified', 'chatgpt_attachment_read_failed');
        }
    }
    assertNotAborted(request.signal);
    return {
        ...request,
        messages: request.messages.map(message => ({
            ...message,
            content: message.content.flatMap((block) => {
                if (block.type !== 'image') return [block];
                // 像素不带附件编号。保留每张图的宿主编号，编辑工具才能精确选择此前的参考图。
                const ref = imageRef(block['attachment']);
                return [
                    { type: 'text', text: attachmentText(ref) },
                    { type: 'image', url: urls.get(ref.attachmentId) },
                ];
            }),
        })),
    };
}
//# sourceMappingURL=images.js.map
