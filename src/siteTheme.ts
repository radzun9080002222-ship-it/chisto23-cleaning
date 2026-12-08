import config from "../site-theme.json";

const theme = config.theme;
if (theme !== "standard-v1" && theme !== "newyear-v2") {
  throw new Error('В site-theme.json укажите тему "standard-v1" или "newyear-v2".');
}

export const isNewYearTheme = theme === "newyear-v2";
