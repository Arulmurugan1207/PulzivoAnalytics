import { Component, DestroyRef, NgZone, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient } from '@angular/common/http';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  applyLaunchOfferResponse,
  defaultLaunchOffer,
  launchOfferUrl,
} from '../../growth/launch-offer';
import {
  offerBarHiddenPath,
  offerBarSentence,
  readOfferBarDismissed,
  setOfferBarOpen,
  writeOfferBarDismissed,
} from './offer-bar.logic';

@Component({
  selector: 'app-offer-bar',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './offer-bar.html',
  styleUrl: './offer-bar.scss',
})
export class OfferBar {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);

  readonly sentence = signal(offerBarSentence());
  readonly visible = signal(false);

  private dismissed = readOfferBarDismissed();
  private offerActive = true;
  private fetched = false;

  constructor() {
    this.sync(this.currentUrl());
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => this.sync(event.urlAfterRedirects));
  }

  dismiss(): void {
    this.dismissed = true;
    writeOfferBarDismissed();
    this.sync(this.currentUrl());
  }

  private currentUrl(): string {
    // location is already the real path on the first tick, before the router
    // emits NavigationEnd (its url is still "/" on a deep link).
    if (typeof location !== 'undefined' && location.pathname) {
      return `${location.pathname}${location.search}`;
    }
    return this.router.url || '/';
  }

  private sync(url: string): void {
    const open = !this.dismissed && this.offerActive && !offerBarHiddenPath(url);
    this.visible.set(open);
    setOfferBarOpen(open);
    if (open) this.loadOffer();
  }

  /** GET /billing/launch-offer. active:false hides the bar. Anything else keeps the static copy. */
  private loadOffer(): void {
    if (this.fetched) return;
    this.fetched = true;
    this.http
      .get(launchOfferUrl(environment.apiUrl))
      .pipe(timeout(4000), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (body) => {
          this.zone.run(() => {
            const next = applyLaunchOfferResponse(defaultLaunchOffer(), body);
            if (!next.active) {
              this.offerActive = false;
              this.sync(this.currentUrl());
              return;
            }
            this.sentence.set(offerBarSentence(next.percent, next.months));
          });
        },
        error: () => {},
      });
  }
}
