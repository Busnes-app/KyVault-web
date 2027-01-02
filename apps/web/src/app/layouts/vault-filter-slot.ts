import { Injectable, signal, TemplateRef } from "@angular/core";

/** The vault route owns the filter bindings and providers, the user layout owns their placement. */
@Injectable()
export class VaultFilterSlot {
  readonly template = signal<TemplateRef<void> | null>(null);
}
