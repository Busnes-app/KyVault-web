import { ChangeDetectionStrategy, Component, input } from "@angular/core";

import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

import { KyAboutTriggerComponent } from "./ky-about-dialog.component";

/** The suite's one-line footer: legal links (Krotri only), License, and the operator line. */
@Component({
  selector: "ky-legal-footer",
  standalone: true,
  imports: [KyAboutTriggerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ky-legal-footer">
      <div class="ky-legal-links">
        @if (brand.legal; as legal) {
          <a [href]="legal.eula" target="_blank" rel="noopener noreferrer">EULA</a>
          <span aria-hidden="true">·</span>
          <a [href]="legal.privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>
          <span aria-hidden="true">·</span>
        }
        <ky-about-trigger [label]="licenseLabel()" [version]="version()"></ky-about-trigger>
      </div>
      <p class="ky-legal-line">{{ brand.operatorLine }}</p>
    </div>
  `,
})
export class KyLegalFooterComponent {
  readonly version = input<string | undefined>(undefined);
  readonly licenseLabel = input<string>("License");
  protected readonly brand = KY_BRAND;
}
