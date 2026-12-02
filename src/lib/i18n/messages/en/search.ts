import { plural } from '../../format';

/**
 * Filters and sorting typed into the search field. The filter words
 * themselves (`score:`, `did:`, `sort:longest`…) stay in English in every
 * language; these messages explain them.
 */
export default {
  /** What each filter word does, next to it in the suggestions. */
  keys: {
    score: 'Day score',
    did: 'Habit done that day',
    missed: 'Habit missed that day',
    unmarked: 'Habit not marked that day',
    in: 'Location or subtitle',
    chars: 'Length in characters',
    words: 'Length in words',
    year: 'Year, or years like 2021-2023',
    from: 'From a date, like 2024-03',
    to: 'Up to a date, like 2024-06-30',
    month: 'Month of any year',
    on: 'Day of the week, or this day',
    sort: 'Order of the results',
  },
  /** Short names for the filter buttons above the results. */
  chips: {
    score: 'Score',
    did: 'Done',
    missed: 'Missed',
    in: 'Location',
    chars: 'Length',
    year: 'Year',
    month: 'Month',
    on: 'Day',
  },
  /** What a suggested value means. */
  hints: {
    scoreTop: 'Best days',
    scoreGood: 'Good days',
    scoreMid: 'Average days',
    scoreLow: 'Hard days',
    scoreNone: 'Days without a score',
    long: 'Long entries',
    medium: 'Medium entries',
    short: 'Short entries',
    noPlace: 'No location',
    onThisDay: 'This day in every year',
    weekend: 'Saturdays and Sundays',
    weekdays: 'Monday to Friday',
  },
  /** A habit suggested as a filter; `{habit}` is its name. */
  habitDone: '{habit}, done',
  habitMissed: '{habit}, missed',
  habitUnmarked: '{habit}, not marked',
  sorts: {
    newest: 'Newest first',
    oldest: 'Oldest first',
    longest: 'Longest first',
    shortest: 'Shortest first',
    best: 'Best days first',
    worst: 'Worst days first',
    shuffle: 'Shuffled',
  },
  /** The sort button, read out; `{sort}` is the order in use. */
  sortResults: 'Sort results, now {sort}',
  addFilter: 'Add a filter',
  /** Above the filter list in an empty search field. */
  startHint: 'Type to search, or add a filter',
  completeHint: 'Tab to complete',
  /** Under the result count: the words of every result, and their average day score. */
  wordTotal: plural({ one: '{count} word', other: '{count} words' }),
  wordTotalScore: plural({
    one: '{count} word, average score {score}',
    other: '{count} words, average score {score}',
  }),
  /** A result's day score, read out. */
  dayScore: 'Day score {score}',
  /** How many entries a suggested filter would leave. */
  wouldLeave: plural({ one: '{count} entry', other: '{count} entries' }),
};
