/**
 * 9-Bucket Radial Progress UI
 *
 * Displays a 3×3 grid of dots representing face pose buckets.
 * As the user moves their head, the corresponding bucket lights up.
 * This creates the illusion of continuous 30fps scanning while the
 * ML engine only runs once per bucket.
 */
import React from 'react';
import {View, StyleSheet} from 'react-native';
import {BUCKETS, type Bucket, bucketProgress} from '../ai/bucketEngine';
import {T} from '../theme';

type Props = {
  filled: Set<Bucket>;
  active: Bucket | null;
};

export function BucketProgressUI({filled, active}: Props) {
  const pct = bucketProgress(filled);

  return (
    <View style={s.container}>
      <View style={s.grid}>
        {BUCKETS.map(b => {
          const isFilled = filled.has(b);
          const isActive = active === b;
          return (
            <View
              key={b}
              style={[
                s.dot,
                isFilled && s.dotFilled,
                isActive && !isFilled && s.dotActive,
              ]}
            />
          );
        })}
      </View>
      <View style={s.track}>
        <View style={[s.fill, {width: `${pct}%`}]} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  container: {width: '100%', gap: 12, alignItems: 'center'},
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    width: 120,
    height: 120,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: T.surfaceHigh,
    borderColor: T.border,
    borderWidth: 1,
  },
  dotFilled: {
    backgroundColor: T.purple,
    borderColor: T.purpleLight,
    shadowColor: T.purple,
    shadowOpacity: 0.8,
    shadowRadius: 8,
    elevation: 6,
  },
  dotActive: {
    backgroundColor: T.purpleDeep,
    borderColor: T.purple,
    borderWidth: 2,
  },
  track: {
    width: '100%',
    height: 4,
    backgroundColor: T.surfaceHigh,
    borderRadius: 2,
    overflow: 'hidden',
  },
  fill: {
    height: 4,
    backgroundColor: T.purple,
    borderRadius: 2,
  },
});
