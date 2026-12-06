export type ExperimentVariantId = 'BASE' | 'B0' | 'L1' | 'L2' | 'L3' | 'V1' | 'V2' | 'V3' | 'V4' |
  'C1' | 'A1' | 'A2' | 'O1' | 'S1' | 'D1';

export type ExperimentArchitecture = 'baseline' | 'llm' | 'vlm' | 'combo' | 'agent' |
  'agent-verified' | 'online' | 'spatial' | 'photo-match';

export type ExperimentVariant = {
  id: ExperimentVariantId;
  name: string;
  architecture: ExperimentArchitecture;
  conversationModel: string;
  cameraModel: string;
  minRamGb: number;
  hypothesis: string;
};

export const experimentVariants: Record<ExperimentVariantId, ExperimentVariant> = {
  BASE: { id: 'BASE', name: 'Archangel', architecture: 'baseline', conversationModel: 'qwen3', cameraModel: 'detector', minRamGb: 6,
    hypothesis: 'Main app with selectable models and speech engines.' },
  B0: { id: 'B0', name: 'Archangel B0', architecture: 'baseline', conversationModel: 'qwen3', cameraModel: 'detector', minRamGb: 6,
    hypothesis: 'Measure detector, saved-memory, and voice baselines before generative inference.' },
  L1: { id: 'L1', name: 'Archangel L1', architecture: 'llm', conversationModel: 'qwen3', cameraModel: 'detector', minRamGb: 6,
    hypothesis: 'Small text LLM adds useful grounded conversation at acceptable latency.' },
  L2: { id: 'L2', name: 'Archangel L2', architecture: 'llm', conversationModel: 'qwen17', cameraModel: 'detector', minRamGb: 8,
    hypothesis: 'A larger Qwen model improves conversation enough to justify memory and time.' },
  L3: { id: 'L3', name: 'Archangel L3', architecture: 'llm', conversationModel: 'smollm17', cameraModel: 'detector', minRamGb: 8,
    hypothesis: 'A similarly sized model family changes instruction following and groundedness.' },
  V1: { id: 'V1', name: 'Archangel V1', architecture: 'vlm', conversationModel: 'qwen3', cameraModel: 'smol256', minRamGb: 6,
    hypothesis: 'A small VLM recognizes personal objects outside the detector taxonomy.' },
  V2: { id: 'V2', name: 'Archangel V2', architecture: 'vlm', conversationModel: 'qwen3', cameraModel: 'smol500', minRamGb: 8,
    hypothesis: 'A larger VLM reduces missed and false personal-item matches.' },
  V3: { id: 'V3', name: 'Archangel V3', architecture: 'vlm', conversationModel: 'qwen35_08', cameraModel: 'qwen35_08', minRamGb: 8,
    hypothesis: 'One unified vision-language model avoids a model handoff.' },
  V4: { id: 'V4', name: 'Archangel V4', architecture: 'vlm', conversationModel: 'qwen35_2b', cameraModel: 'qwen35_2b', minRamGb: 12,
    hypothesis: 'A larger unified VLM improves quality enough to justify a 12 GB phone.' },
  C1: { id: 'C1', name: 'Archangel C1', architecture: 'combo', conversationModel: 'qwen3', cameraModel: 'smol500', minRamGb: 8,
    hypothesis: 'Structured VLM evidence plus an LLM improves grounded dialogue.' },
  A1: { id: 'A1', name: 'Archangel A1', architecture: 'agent', conversationModel: 'qwen3', cameraModel: 'smol500', minRamGb: 8,
    hypothesis: 'A constrained tool agent improves multi-step item finding.' },
  A2: { id: 'A2', name: 'Archangel A2', architecture: 'agent-verified', conversationModel: 'qwen3', cameraModel: 'smol500', minRamGb: 8,
    hypothesis: 'A verification pass reduces unsupported claims enough to justify added latency.' },
  O1: { id: 'O1', name: 'Archangel O1', architecture: 'online', conversationModel: 'qwen3', cameraModel: 'detector', minRamGb: 6,
    hypothesis: 'Private online inference improves quality with measurable latency and token cost.' },
  S1: { id: 'S1', name: 'Archangel S1', architecture: 'spatial', conversationModel: 'qwen3', cameraModel: 'detector', minRamGb: 8,
    hypothesis: 'Confidence-filtered Raw Depth yields a more useful room reference.' },
  D1: { id: 'D1', name: 'Archangel D1', architecture: 'photo-match', conversationModel: 'qwen3', cameraModel: 'detector', minRamGb: 6,
    hypothesis: 'Saved-photo similarity finds personal items that COCO detection misses.' },
};

export function requiredLocalModelIds(
  variant: ExperimentVariant,
  selection: { conversation: string; camera: string },
  assistantMode: 'offline' | 'online' = 'offline',
): string[] {
  if (variant.id === 'O1' || (variant.id === 'BASE' && assistantMode === 'online')) return [];
  const architecture = variant.architecture;
  if (architecture === 'baseline' && variant.id !== 'BASE') return [];
  if (architecture === 'online' || architecture === 'spatial' || architecture === 'photo-match') return [];
  const needsText = variant.id === 'BASE' || architecture === 'llm' || architecture === 'combo' ||
    architecture === 'agent' || architecture === 'agent-verified' ||
    variant.id === 'V3' || variant.id === 'V4';
  const needsCamera = variant.id === 'BASE' || architecture === 'vlm' || architecture === 'combo' ||
    architecture === 'agent' || architecture === 'agent-verified';
  return [...new Set([
    ...(needsText ? [selection.conversation] : []),
    ...(needsCamera && selection.camera !== 'detector' ? [selection.camera] : []),
  ])];
}
