import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  Platform,
  Animated,
  Modal,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

export const KID_AVATARS = ['🦁', '🐼', '🚀', '🦄', '🐸', '🦊', '🐙', '🦖', '🦋', '🐶', '🐱', '⭐'];

export const THEME_COLORS = [
  { name: 'Ruby', hex: '#EF4444' },
  { name: 'Sky', hex: '#3B82F6' },
  { name: 'Mint', hex: '#10B981' },
  { name: 'Grape', hex: '#8B5CF6' },
  { name: 'Sunny', hex: '#F59E0B' },
  { name: 'Berry', hex: '#EC4899' },
];

interface Profile {
  id: string;
  name: string;
  avatar?: string;
  accentColor?: string;
}

interface ProfileSelectorProps {
  profiles: Profile[];
  onSelect: (child: Profile) => void;
  onCustomize: (childId: string, update: { avatar: string; accentColor: string }) => Promise<void>;
  onLogout: () => void;
}

const AnimatedProfileCard = ({
  child,
  index,
  onPress,
  onEdit,
}: {
  child: Profile;
  index: number;
  onPress: () => void;
  onEdit: () => void;
}) => {
  const entrance = useRef(new Animated.Value(0)).current;
  const pressScale = useRef(new Animated.Value(1)).current;
  const bob = useRef(new Animated.Value(0)).current;
  const accent = child.accentColor || '#EF4444';
  const avatar = child.avatar || '🦁';

  useEffect(() => {
    Animated.spring(entrance, {
      toValue: 1,
      delay: index * 90,
      friction: 6,
      tension: 60,
      useNativeDriver: true,
    }).start();

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(bob, {
          toValue: -6,
          duration: 1800 + (index % 3) * 350,
          useNativeDriver: true,
        }),
        Animated.timing(bob, {
          toValue: 0,
          duration: 1800 + (index % 3) * 350,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [entrance, bob, index]);

  const handlePressIn = () => {
    Animated.spring(pressScale, {
      toValue: 0.9,
      friction: 5,
      useNativeDriver: true,
    }).start();
  };

  const handlePressOut = () => {
    Animated.spring(pressScale, {
      toValue: 1,
      friction: 4,
      tension: 80,
      useNativeDriver: true,
    }).start();
  };

  return (
    <Animated.View
      style={[
        styles.cardWrap,
        {
          opacity: entrance,
          transform: [
            { scale: Animated.multiply(entrance, pressScale) },
            {
              translateY: entrance.interpolate({
                inputRange: [0, 1],
                outputRange: [28, 0],
              }),
            },
          ],
        },
      ]}
    >
      <TouchableOpacity
        activeOpacity={0.95}
        onPress={onPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        style={styles.profileCard}
      >
        <Animated.View
          style={[
            styles.avatarTile,
            {
              borderColor: accent,
              backgroundColor: `${accent}24`,
              transform: [{ translateY: bob }],
            },
          ]}
        >
          <Text style={styles.avatarEmoji}>{avatar}</Text>
        </Animated.View>
        <Text style={styles.profileName}>{child.name}</Text>
      </TouchableOpacity>

      <TouchableOpacity style={[styles.editBadge, { backgroundColor: accent }]} onPress={onEdit}>
        <Ionicons name="color-palette" size={14} color="#FFFFFF" />
      </TouchableOpacity>
    </Animated.View>
  );
};

export default function ProfileSelector({
  profiles,
  onSelect,
  onCustomize,
  onLogout,
}: ProfileSelectorProps) {
  const [editing, setEditing] = useState<Profile | null>(null);
  const [draftAvatar, setDraftAvatar] = useState('🦁');
  const [draftColor, setDraftColor] = useState('#EF4444');
  const [saving, setSaving] = useState(false);

  const headerOpacity = useRef(new Animated.Value(0)).current;
  const previewBounce = useRef(new Animated.Value(1)).current;
  const modalScale = useRef(new Animated.Value(0.85)).current;

  useEffect(() => {
    Animated.timing(headerOpacity, {
      toValue: 1,
      duration: 450,
      useNativeDriver: true,
    }).start();
  }, [headerOpacity]);

  const openCustomizer = (child: Profile) => {
    setEditing(child);
    setDraftAvatar(child.avatar || '🦁');
    setDraftColor(child.accentColor || '#EF4444');
    modalScale.setValue(0.82);
    Animated.spring(modalScale, {
      toValue: 1,
      friction: 6,
      tension: 75,
      useNativeDriver: true,
    }).start();
  };

  const triggerPreviewPop = () => {
    previewBounce.setValue(0.72);
    Animated.spring(previewBounce, {
      toValue: 1,
      friction: 4,
      tension: 120,
      useNativeDriver: true,
    }).start();
  };

  const handleSave = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await onCustomize(editing.id, { avatar: draftAvatar, accentColor: draftColor });
      setEditing(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <Animated.View style={[styles.header, { opacity: headerOpacity }]}>
        <Text style={styles.title}>Who&apos;s Watching?</Text>
        <TouchableOpacity onPress={onLogout} style={styles.logoutBtn}>
          <Text style={styles.logoutText}>Logout</Text>
        </TouchableOpacity>
      </Animated.View>

      {profiles.length === 0 ? (
        <Text style={styles.emptyText}>No profiles found. Create one in the Parent Dashboard!</Text>
      ) : (
        <ScrollView contentContainerStyle={styles.grid}>
          {profiles.map((child, idx) => (
            <AnimatedProfileCard
              key={child.id}
              child={child}
              index={idx}
              onPress={() => onSelect(child)}
              onEdit={() => openCustomizer(child)}
            />
          ))}
        </ScrollView>
      )}

      {/* Animated Avatar & Color Theme Picker Modal */}
      <Modal visible={Boolean(editing)} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <View style={styles.modalBackdrop}>
          <Animated.View style={[styles.modalCard, { transform: [{ scale: modalScale }] }]}>
            <Text style={styles.modalTitle}>Customize {editing?.name}</Text>

            <Animated.View
              style={[
                styles.previewCircle,
                {
                  borderColor: draftColor,
                  backgroundColor: `${draftColor}28`,
                  transform: [{ scale: previewBounce }],
                },
              ]}
            >
              <Text style={styles.previewEmoji}>{draftAvatar}</Text>
            </Animated.View>

            <Text style={styles.sectionLabel}>Pick an Avatar</Text>
            <View style={styles.avatarGrid}>
              {KID_AVATARS.map((emoji) => {
                const selected = draftAvatar === emoji;
                return (
                  <TouchableOpacity
                    key={emoji}
                    onPress={() => {
                      setDraftAvatar(emoji);
                      triggerPreviewPop();
                    }}
                    style={[
                      styles.avatarChoice,
                      selected && { borderColor: draftColor, backgroundColor: `${draftColor}26` },
                    ]}
                  >
                    <Text style={styles.avatarChoiceText}>{emoji}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.sectionLabel}>Pick a Theme Color</Text>
            <View style={styles.colorRow}>
              {THEME_COLORS.map((c) => {
                const selected = draftColor.toLowerCase() === c.hex.toLowerCase();
                return (
                  <TouchableOpacity
                    key={c.hex}
                    onPress={() => {
                      setDraftColor(c.hex);
                      triggerPreviewPop();
                    }}
                    style={[
                      styles.colorDot,
                      { backgroundColor: c.hex },
                      selected && styles.colorDotSelected,
                    ]}
                  >
                    {selected && <Ionicons name="checkmark" size={16} color="#FFFFFF" />}
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditing(null)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveBtn, { backgroundColor: draftColor }]}
                onPress={handleSave}
                disabled={saving}
              >
                <Text style={styles.saveText}>{saving ? 'Saving...' : 'Save Style'}</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F0F0F', paddingTop: Platform.OS === 'android' ? 40 : 20 },
  header: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 22, paddingVertical: 18, alignItems: 'center' },
  title: { fontSize: 28, fontWeight: '800', color: '#FFFFFF', letterSpacing: -0.6 },
  logoutBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: '#272727' },
  logoutText: { color: '#CCCCCC', fontSize: 14, fontWeight: '600' },
  emptyText: { padding: 40, textAlign: 'center', color: '#AAAAAA', fontSize: 15 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 26, paddingTop: 32, paddingHorizontal: 16, paddingBottom: 40 },
  cardWrap: { position: 'relative', alignItems: 'center' },
  profileCard: { alignItems: 'center', width: 124 },
  avatarTile: {
    width: 112,
    height: 112,
    borderRadius: 28,
    borderWidth: 3,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  avatarEmoji: { fontSize: 54 },
  profileName: { color: '#FFFFFF', fontSize: 17, fontWeight: '700', textAlign: 'center' },
  editBadge: {
    position: 'absolute',
    top: -6,
    right: -2,
    width: 30,
    height: 30,
    borderRadius: 15,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#0F0F0F',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#181818',
    borderRadius: 24,
    padding: 24,
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2F2F2F',
  },
  modalTitle: { fontSize: 22, fontWeight: '800', color: '#FFFFFF', marginBottom: 16 },
  previewCircle: {
    width: 96,
    height: 96,
    borderRadius: 30,
    borderWidth: 3.5,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },
  previewEmoji: { fontSize: 48 },
  sectionLabel: { alignSelf: 'flex-start', color: '#AAAAAA', fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 10 },
  avatarGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, marginBottom: 20, width: '100%' },
  avatarChoice: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#272727',
    borderWidth: 2,
    borderColor: 'transparent',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarChoiceText: { fontSize: 24 },
  colorRow: { flexDirection: 'row', justifyContent: 'space-between', width: '100%', marginBottom: 24 },
  colorDot: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 3,
    borderColor: 'transparent',
  },
  colorDotSelected: { borderColor: '#FFFFFF' },
  modalActions: { flexDirection: 'row', gap: 12, width: '100%' },
  cancelBtn: { flex: 1, paddingVertical: 12, borderRadius: 14, backgroundColor: '#272727', alignItems: 'center' },
  cancelText: { color: '#FFFFFF', fontWeight: '600', fontSize: 15 },
  saveBtn: { flex: 1, paddingVertical: 12, borderRadius: 14, alignItems: 'center' },
  saveText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
});
