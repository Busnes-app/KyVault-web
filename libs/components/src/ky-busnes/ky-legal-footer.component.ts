import { ChangeDetectionStrategy, Component } from "@angular/core";

import { KY_BRAND } from "@bitwarden/common/platform/theming/ky-brand";

/**
 * The suite's legal footer (ky-ui `.ky-legal-footer`, owner 21 Dec 2026): the EULA · Privacy Policy
 * row (Krotri only), then the operator line, then, in the hosted Krotri build, the "Code not
 * verified" notice. No licence or copyright here: the signed-in shell's licence line is in the
 * sidebar (`ky-sidebar-footer`).
 */
@Component({
  selector: "ky-legal-footer",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ky-legal-footer">
      @if (brand.legal; as legal) {
        <div class="ky-legal-links">
          <a [href]="legal.eula" target="_blank" rel="noopener noreferrer">EULA</a>
          <span aria-hidden="true">·</span>
          <a [href]="legal.privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>
        </div>
      }
      <p class="ky-legal-line">{{ brand.operatorLine }}</p>
      @if (brand.codeNotice; as notice) {
        <p class="ky-code-notice" role="note">{{ notice }}</p>
      }
    </div>
  `,
})
export class KyLegalFooterComponent {
  protected readonly brand = KY_BRAND;
}
