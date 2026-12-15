import theme from "../../theme.css";
import geist from "../../fonts/geist-latin.woff2";
import mono from "../../fonts/geist-mono-latin.woff2";
import license from "../../fonts/OFL.txt";
import createDashboard from "./worker";

export default createDashboard(theme, {
  "fonts/geist-latin.woff2": geist,
  "fonts/geist-mono-latin.woff2": mono,
  "fonts/OFL.txt": license,
});
