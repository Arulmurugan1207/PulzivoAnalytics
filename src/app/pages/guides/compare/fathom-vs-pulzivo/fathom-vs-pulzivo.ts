import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { trackConversion } from '../../../../analytics/conversion';
import { FATHOM_VS } from '../../longtail-copy';

@Component({
  selector: 'app-fathom-vs-pulzivo',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './fathom-vs-pulzivo.html',
  styleUrl: '../../guide.scss',
})
export class FathomVsPulzivo {
  readonly trackId = FATHOM_VS.trackId;
  readonly kicker = FATHOM_VS.kicker;
  readonly lede = FATHOM_VS.lede;
  readonly otherName = FATHOM_VS.otherName;
  readonly tableTitle = FATHOM_VS.tableTitle;
  readonly tableIntro = FATHOM_VS.tableIntro;
  readonly tableNote = FATHOM_VS.tableNote;
  readonly sections = FATHOM_VS.sections;
  readonly rows = FATHOM_VS.rows;
  readonly faqs = FATHOM_VS.faqs;
  readonly related = FATHOM_VS.related;

  track(location: string): void {
    trackConversion('cta_click', { location });
  }
}
