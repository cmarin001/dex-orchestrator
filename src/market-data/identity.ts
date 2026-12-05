import { normalizeAddress, type Target } from "../../schemas/common.js";

export const targetKey = ({ chain, token, pair }: Target): string =>
  `${chain}:${normalizeAddress(chain, token)}:${normalizeAddress(chain, pair)}`;
export const reconKey = ({ chain, token }: Pick<Target,"chain"|"token">): string =>
  `${chain}:${normalizeAddress(chain, token)}`;
