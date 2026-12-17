import { describe, expect, it } from 'vitest';
import { rankUkrainianNameMatches, ukrainianNameTokens } from '../src/modules/food-catalog/food-name-ua-rank';

const names = (query: string, values: string[]) =>
  rankUkrainianNameMatches(query, values.map((nameUa) => ({ nameUa }))).map((item) => item.nameUa);

describe('ukrainianNameTokens', () => {
  it('lowercases, drops apostrophes and splits on digits and punctuation', () => {
    expect(ukrainianNameTokens('М’ясо свиняче 3,25%')).toEqual(['мясо', 'свиняче']);
    expect(ukrainianNameTokens("Картопля о'браєн")).toEqual(['картопля', 'обраєн']);
  });
});

describe('rankUkrainianNameMatches', () => {
  it('puts the plain whole milk before the fat, sheep and soy variants of "молоко"', () => {
    const ranked = names('молоко', [
      'Соєве молоко',
      'Молоко овече',
      'Молоко знежирене',
      'Молоко незбиране 3,25%',
      'Кокосове молоко',
      'Молоко козяче з вітаміном D',
      'Молоко грудне зріле',
    ]);
    expect(ranked[0]).toBe('Молоко незбиране 3,25%');
    expect(ranked[1]).toBe('Молоко знежирене');
    expect(ranked.indexOf('Молоко овече')).toBeLessThan(ranked.indexOf('Соєве молоко'));
    expect(ranked.indexOf('Молоко грудне зріле')).toBeLessThan(ranked.indexOf('Соєве молоко'));
    expect(ranked.indexOf('Молоко знежирене')).toBeLessThan(ranked.indexOf('Молоко овече'));
    expect(ranked.slice(-2).sort()).toEqual(['Кокосове молоко', 'Соєве молоко']);
  });

  it('puts the plain word before the raw, cooked and juice forms of "морква"', () => {
    const ranked = names('морква', [
      'Морквяний сік консервований',
      'Морква варена',
      'Морква сушена',
      'Морква зріла сира',
      'Морква сира',
    ]);
    expect(ranked[0]).toBe('Морква сира');
    expect(ranked[1]).toBe('Морква зріла сира');
    expect(ranked[ranked.length - 1]).toBe('Морквяний сік консервований');
  });

  it('puts the natural yogurt before a flavoured one, whatever its length', () => {
    expect(names('йогурт', ['Йогурт грецький ананасовий 2%', 'Йогурт натуральний з незбираного молока'])[0])
      .toBe('Йогурт натуральний з незбираного молока');
  });

  it('puts an exact plain name before every longer name', () => {
    expect(names('морква', ['Морква сира', 'Морква'])).toEqual(['Морква', 'Морква сира']);
  });

  it('keeps the input order when the query has no Ukrainian words', () => {
    expect(names('carrot', ['b', 'a'])).toEqual(['b', 'a']);
  });

  it('ranks a multi-word head match above a word found inside the name', () => {
    const ranked = names('яловичий фарш', ['Фарш яловичий сирий', 'Яловичий фарш сирий']);
    expect(ranked[0]).toBe('Яловичий фарш сирий');
  });

  it('puts a name that has every query word before one that has only some', () => {
    const ranked = names('брюссельська капуста', ['Капуста білоголова сира', 'Брюссельська сира', 'Капуста брюссельська варена']);
    expect(ranked[0]).toBe('Капуста брюссельська варена');
    expect(ranked.indexOf('Капуста білоголова сира')).toBeGreaterThan(ranked.indexOf('Брюссельська сира'));
  });

  it('keeps the head word first when a query word is missing from the name', () => {
    const ranked = names('буряк столовий', ['Сир столовий', 'Буряк сирий']);
    expect(ranked[0]).toBe('Буряк сирий');
  });

  it('puts the name that starts with the typed word before a name that only contains its prefix', () => {
    const ranked = names('персики', ['Персиковий пиріг', 'Персики жовті сирі']);
    expect(ranked[0]).toBe('Персики жовті сирі');
  });

  it('puts the name that is the typed word before a longer name with a synonym word', () => {
    const ranked = names('тиква', ['Гарбуз сирий зі шкіркою', 'Гарбуз сирий']);
    expect(ranked[0]).toBe('Гарбуз сирий');
  });
});
