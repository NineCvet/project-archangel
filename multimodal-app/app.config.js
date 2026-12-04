const base = require('./app.json').expo;
const ids = new Set(['B0', 'L1', 'L2', 'L3', 'V1', 'V2', 'V3', 'V4', 'C1', 'A1', 'A2', 'O1', 'S1', 'D1']);
const requested = (process.env.EXPO_PUBLIC_ARCHANGEL_VARIANT || 'BASE').toUpperCase();
const variant = ids.has(requested) ? requested : 'BASE';
const suffix = variant === 'BASE' ? '' : `.exp.${variant.toLowerCase()}`;
const revision = process.env.ARCHANGEL_BUILD_REVISION;
const buildId = ['1.1.1', variant, revision].filter(Boolean).join('-');

module.exports = {
  expo: {
    ...base,
    name: variant === 'BASE' ? 'Archangel' : `Archangel ${variant}`,
    version: '1.1.1',
    scheme: variant === 'BASE' ? base.scheme : `archangel-${variant.toLowerCase()}`,
    android: { ...base.android, package: `com.multimodalapp${suffix}` },
    extra: { ...base.extra, experimentVariant: variant, buildId },
  },
};
