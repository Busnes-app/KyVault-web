import { enableProdMode, provideZoneChangeDetection } from "@angular/core";
import { platformBrowser } from "@angular/platform-browser";

import { AppModule } from "./app/app.module";
import { dropLeftSignIn } from "./app/tenancy/hosted-sign-in.service";

if (process.env.NODE_ENV === "production") {
  enableProdMode();
}

dropLeftSignIn(window.sessionStorage);

void platformBrowser().bootstrapModule(AppModule, {
  applicationProviders: [provideZoneChangeDetection()],
});
