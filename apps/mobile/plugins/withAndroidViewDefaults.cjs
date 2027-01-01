const { withAndroidStyles } = require("expo/config-plugins");

module.exports = function withAndroidViewDefaults(config) {
  return withAndroidStyles(config, (config) => {
    const appTheme = config.modResults.resources.style?.find(
      (style) => style.$?.name === "AppTheme",
    );
    if (!appTheme) {
      throw new Error("withAndroidViewDefaults: AppTheme is missing from styles.xml.");
    }

    // Include native scrollers such as multiline inputs that don't expose React scroll props.
    appTheme.item ??= [];
    for (const [name, value] of [
      ["editTextBackground", "@null"],
      ["android:editTextBackground", "@null"],
      ["android:overScrollMode", "never"],
    ]) {
      const existing = appTheme.item.find((item) => item.$?.name === name);
      if (existing) {
        existing._ = value;
      } else {
        appTheme.item.push({ $: { name }, _: value });
      }
    }

    return config;
  });
};
