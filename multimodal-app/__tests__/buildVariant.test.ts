function selectedVariant(os: string, metrics: { qaReplay: boolean; qaVariant: string }, configured?: string) {
  const previous = process.env.EXPO_PUBLIC_ARCHANGEL_VARIANT;
  process.env.EXPO_PUBLIC_ARCHANGEL_VARIANT = 'B0';
  let selected = '';
  try {
    jest.isolateModules(() => {
      jest.doMock('react-native', () => ({ Platform: { OS: os }, NativeModules: { ArchangelExperimentMetrics: metrics } }));
      jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: {
        extra: { experimentVariant: configured },
      } } }));
      const { experimentVariant } = jest.requireActual<typeof import('../lib/buildVariant')>('../lib/buildVariant');
      selected = experimentVariant.id;
    });
  } finally {
    jest.dontMock('react-native');
    jest.dontMock('expo-constants');
    if (previous === undefined) delete process.env.EXPO_PUBLIC_ARCHANGEL_VARIANT;
    else process.env.EXPO_PUBLIC_ARCHANGEL_VARIANT = previous;
  }
  return selected;
}

test.each(['D1', 'V2', 'V3'])('uses the native %s variant in the standalone Android QA package', (variant) => {
  expect(selectedVariant('android', { qaReplay: true, qaVariant: variant }, 'L2')).toBe(variant);
});

test.each(['L2','L3','V1','V2','V3'])('uses the packaged %s config even with a stale bundle environment', (variant) => {
  expect(selectedVariant('android', { qaReplay: false, qaVariant: 'D1' }, variant)).toBe(variant);
});

test('uses the packaged config outside Android', () => {
  expect(selectedVariant('ios', { qaReplay: true, qaVariant: 'V3' }, 'B0')).toBe('B0');
});

test('uses the main build when the packaged variant is absent', () => {
  expect(selectedVariant('android', { qaReplay: false, qaVariant: 'V3' })).toBe('BASE');
});
