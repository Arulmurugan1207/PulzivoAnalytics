import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../analytics/conversion';
import { PRIVACY_FRIENDLY } from '../longtail-copy';

@Component({
  selector: 'app-privacy-friendly-analytics',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './privacy-friendly-analytics.html',
  styleUrl: '../guide.scss',
})
export class PrivacyFriendlyAnalytics {
  readonly trackId = PRIVACY_FRIENDLY.trackId;
  readonly kicker = PRIVACY_FRIENDLY.kicker;
  readonly lede = PRIVACY_FRIENDLY.lede;
  readonly otherName = PRIVACY_FRIENDLY.otherName;
  readonly tableTitle = PRIVACY_FRIENDLY.tableTitle;
  readonly tableIntro = PRIVACY_FRIENDLY.tableIntro;
  readonly tableNote = PRIVACY_FRIENDLY.tableNote;
  readonly sections = PRIVACY_FRIENDLY.sections;
  readonly rows = PRIVACY_FRIENDLY.rows;
  readonly faqs = PRIVACY_FRIENDLY.faqs;
  readonly related = PRIVACY_FRIENDLY.related;

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
