-- Remove portion labels containing US-only volume or weight units, using the same
-- case-insensitive whole-word rule as the catalog write path. The write path
-- already filters these labels; this is a one-time cleanup of existing rows.
DELETE FROM food_catalog_portions WHERE label ~* $re$\m(?:fl\.?\s*oz[a-z]*|fluid\s+(?:oz[a-z]*|ounces?)|oz[a-z]*|ounces?|onz[a-z]*|lbs?|pounds?|gallons?|gal|quarts?|qts?|pints?|pts?|fl)\M$re$;
