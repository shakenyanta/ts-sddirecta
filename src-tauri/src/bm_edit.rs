/// Apply a checked byte-range edit, preserving bits outside the optional mask.
pub fn apply_edit(data: &mut [u8], address: usize, expected: &[u8], replacement: &[u8], mask: Option<u8>) -> Result<(), String> {
    if expected.is_empty() || expected.len() != replacement.len() {
        return Err("変更するバイト数が不正です。".into());
    }
    let end = address.checked_add(expected.len()).ok_or("アドレスが不正です。")?;
    let current = data.get_mut(address..end).ok_or("ファイルの範囲外です。")?;
    if let Some(mask) = mask {
        if current.len() != 1 || mask == 0 || replacement[0] & !mask != 0 {
            return Err("ビット範囲が不正です。".into());
        }
        if current[0] & mask != expected[0] & mask {
            return Err("値が他の操作で変更されています。再読み込みしてください。".into());
        }
        current[0] = (current[0] & !mask) | replacement[0];
    } else {
        if current != expected {
            return Err("値が他の操作で変更されています。再読み込みしてください。".into());
        }
        current.copy_from_slice(replacement);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changes_only_requested_range() {
        let mut data = [0xaa, 0x00, 0x90, 0x00, 0xbb];
        apply_edit(&mut data, 1, &[0x00, 0x90, 0x00], &[0x01, 0x23, 0x40], None).unwrap();
        assert_eq!(data, [0xaa, 0x01, 0x23, 0x40, 0xbb]);
    }
    #[test]
    fn preserves_other_bits_even_if_they_changed() {
        let mut data = [0xb3];
        apply_edit(&mut data, 0, &[0xa3], &[0x08], Some(0x0c)).unwrap();
        assert_eq!(data, [0xbb]);
    }
    #[test]
    fn rejects_stale_value_without_modification() {
        let mut data = [0x23];
        assert!(apply_edit(&mut data, 0, &[0x22], &[0], None).is_err());
        assert_eq!(data, [0x23]);
        assert!(apply_edit(&mut data, 0, &[0x20], &[0], Some(3)).is_err());
        assert_eq!(data, [0x23]);
    }
    #[test]
    fn rejects_invalid_ranges_and_masks() {
        let mut data = [1, 2];
        assert!(apply_edit(&mut data, usize::MAX, &[1], &[2], None).is_err());
        assert!(apply_edit(&mut data, 2, &[1], &[2], None).is_err());
        assert!(apply_edit(&mut data, 0, &[1], &[], None).is_err());
        assert!(apply_edit(&mut data, 0, &[1], &[0xff], Some(1)).is_err());
        assert_eq!(data, [1, 2]);
    }
}
