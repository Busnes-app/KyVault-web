import { ChangeDetectionStrategy, Component } from "@angular/core";

// The hosted index uses this same markup before Angular starts.
@Component({
  selector: "ky-login-loader",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./ky-login-loader.component.html",
})
export class KyLoginLoaderComponent {}
