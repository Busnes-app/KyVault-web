import { ChangeDetectionStrategy, Component } from "@angular/core";

import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

// The hosted index uses this same markup before Angular starts.
@Component({
  selector: "ky-login-loader",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./ky-login-loader.component.html",
})
export class KyLoginLoaderComponent {
  protected readonly brandName = KY_BRAND.name;
}
