/** Asenna lukittu salaisuustarkastin kansioon .tools/ ja tulosta sen polku. */
import { installSecretScanner } from "./lib/secret-scanner.ts";

console.log(await installSecretScanner());
