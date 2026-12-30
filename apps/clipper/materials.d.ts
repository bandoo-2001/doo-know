import type { AiInput } from '../../shared/ai-contracts';
import type { AiMaterial } from '../../shared/ai-materials';

type Point = { x: number; y: number };
export function siteAddress(value: string): string;
export function sourceAddress(value: string): string;
export function clipText(title: string, text: string, where?: string): AiMaterial;
export function cropBox(
  from: Point,
  to: Point,
  width: number,
  height: number,
): (Point & { w: number; h: number }) | null;
export function buildInput(
  materials: AiMaterial[],
  question: string,
  model: string,
  scope: string,
  library: boolean,
  conversation?: string,
): AiInput & { expectedScope: string };
