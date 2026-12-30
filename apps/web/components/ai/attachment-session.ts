import { computed, ref } from 'vue';
import {
  type AiMaterial,
  materialProblem,
  reserveFor,
  priceFor,
} from '../../../../shared/ai-materials';
import type { AiPreview } from '../../../../shared/ai-contracts';
import { attachment, type LocalAttachment } from './attachment-reader';

export type PickedMaterial = AiMaterial & { fileId?: string; hash?: string };
export function createAttachments() {
  const files = ref<LocalAttachment[]>([]);
  const materials = ref<PickedMaterial[]>([]);
  const fileId = ref('');
  const alert = ref('');
  function addFiles(incoming: File[]) {
    const errors: string[] = [];
    let first = '';
    for (const file of incoming) {
      try {
        if (files.value.length >= 8) {
          errors.push('临时文件最多 8 份');
          break;
        }
        if (files.value.reduce((n, x) => n + x.file.size, 0) + file.size > 48 * 1024 * 1024)
          throw Error('临时文件合计上限为 48 MiB');
        const f = attachment(file);
        files.value.push(f);
        first ||= f.id;
      } catch (e) {
        errors.push(file.name + ' · ' + (e instanceof Error ? e.message : '读取失败'));
      }
    }
    alert.value = errors.join('。');
    if (first) fileId.value = first;
  }
  function add(item: AiMaterial) {
    const next = [...materials.value, { ...item, fileId: fileId.value || undefined }];
    alert.value = materialProblem(next);
    if (alert.value) return false;
    materials.value = next;
    fileId.value = '';
    return true;
  }
  function remove(id: string) {
    files.value = files.value.filter((f) => f.id !== id);
    materials.value = materials.value.filter((f) => f.fileId !== id);
    if (!files.value.length) fileId.value = '';
    else if (fileId.value === id) fileId.value = files.value[0].id;
  }
  function reset() {
    files.value = [];
    materials.value = [];
    fileId.value = '';
    alert.value = '';
  }
  const payload = computed(() =>
    materials.value.map(({ fileId, hash, ...rest }) => {
      const retained = files.value.find((f) => f.id === fileId)?.remote;
      return retained ? { ...rest, retained } : rest;
    }),
  );
  return { files, materials, fileId, alert, addFiles, add, remove, reset, payload };
}
export function selectionCosts(preview: AiPreview, chosen: number[]) {
  const { tokenParts, pricing } = preview;
  if (!tokenParts || !pricing) return;
  const { units } = tokenParts;
  const active = preview.sources.flatMap((s, i) => (chosen.includes(s.index) ? [i] : []));
  const extra = units
    ? active.reduce((n, i) => n + units.sources[i], Math.max(0, active.length - 1))
    : 0;
  const counts = units
    ? units.bases.map((n) => Math.ceil((n + extra) / 2))
    : [active.reduce((n, i) => n + tokenParts.sources[i], tokenParts.base)];
  const tokens = counts.reduce((n, v) => n + v, 0);
  const reserve = counts.reduce((n, v) => n + reserveFor(pricing, v), 0);
  const blocked =
    preview.research?.ceiling && reserve > preview.research.ceiling
      ? '超过本轮上限'
      : pricing.remaining !== undefined && reserve > pricing.remaining
        ? '超过剩余月预算'
        : '';
  return { tokens, reserve, blocked };
}
export function previewPrice(preview: AiPreview, chosen: number[]) {
  const values = selectionCosts(preview, chosen);
  const { pricing } = preview;
  if (!pricing || !values) return '';
  const { tokens, reserve, blocked } = values;
  const pieces = [
    (preview.research ? preview.research.steps.length + ' 项合计约 ' : '约 ') +
      tokens.toLocaleString('zh-CN') +
      ' 输入 Token',
  ];
  if (!preview.local && (!pricing.inputPrice || !pricing.outputPrice))
    pieces.push('单价不完整，费用未知');
  else if (preview.local && !pricing.inputPrice && !pricing.outputPrice) pieces.push('本机模型');
  else
    pieces.push(
      '输入约 ¥' + priceFor(pricing, tokens, 0).toFixed(5),
      '预留约 ¥' + reserve.toFixed(5),
    );
  if (pricing.remaining !== undefined) pieces.push('月预算剩余 ¥' + pricing.remaining.toFixed(2));
  if (blocked) pieces.push(blocked + '，请减少材料或调整计划');
  return pieces.join(' · ');
}
