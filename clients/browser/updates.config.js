export default {
  exclude: ['typescript', 'eslint', '@camera.ui/transport', '@camera.ui/logger', 'vue-tsc', '@stylistic/eslint-plugin'],
  cooldown: '7d',
  overrides: [
    {
      include: [
        /^(@camera\.ui\/|camera\.ui$|node-av(-light|-lgpl)?$|@seydx\/|camera[-_]ui[-_]|github\.com\/(cameraui|seydx)\/)/,
        /^(electron$|@capacitor(-firebase)?\/|@(capawesome|capgo|aparajita|erkamyaman)\/capacitor-|capacitor-native-settings$)/,
      ],
      cooldown: 0,
    },
  ],
};
