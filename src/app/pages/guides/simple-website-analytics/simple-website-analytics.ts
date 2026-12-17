import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../analytics/conversion';
import { SMALL_BUSINESS } from '../longtail-copy';

@Component({
  selector: 'app-simple-website-analytics',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './simple-website-analytics.html',
  styleUrl: '../guide.scss',
})
export class SimpleWebsiteAnalytics {
  readonly trackId = SMALL_BUSINESS.trackId;
  readonly kicker = SMALL_BUSINESS.kicker;
  readonly lede = SMALL_BUSINESS.lede;
  readonly otherName = SMALL_BUSINESS.otherName;
  readonly tableTitle = SMALL_BUSINESS.tableTitle;
  readonly tableIntro = SMALL_BUSINESS.tableIntro;
  readonly tableNote = SMALL_BUSINESS.tableNote;
  readonly sections = SMALL_BUSINESS.sections;
  readonly rows = SMALL_BUSINESS.rows;
  readonly faqs = SMALL_BUSINESS.faqs;
  readonly related = SMALL_BUSINESS.related;

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
