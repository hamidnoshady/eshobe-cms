'use client'

import { SelectInput, useField, useFormFields } from '@payloadcms/ui'
import React, { useMemo } from 'react'

import { localizedText, variationAxes } from '@/lib/product-commerce'

import { readVariationAttributes } from './variationFormState'

/**
 * The attribute combination of one variation, as selects instead of raw JSON.
 *
 * The stored shape stays the JSON map the importer and checkout already read
 * (`{"color":"قرمز"}`); this field only replaces the editor for it, so an
 * operator never has to type braces. Options come from the product's own
 * attributes and the values are the option text, matching what the generator
 * writes and what `sameCombination` compares.
 */
export const VariationAttributesField: React.FC<{ path: string }> = ({ path }) => {
  const fields = useFormFields(([all]) => all)
  const attributes = useMemo(() => readVariationAttributes(fields), [fields])
  const valuesPath = path.replace(/\.attributeEditor$/, '.attributeValues')
  const { setValue, value } = useField<Record<string, unknown>>({ path: valuesPath })
  const current = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const axes = variationAxes(attributes)

  if (axes.length === 0) {
    return (
      <p className="bizamiz-muted">
        هنوز ویژگی‌ای برای تنوع تعریف نشده است. در بخش «ویژگی‌ها» گزینهٔ «استفاده در تنوع» را روشن کنید.
      </p>
    )
  }

  return (
    <div className="bizamiz-stack">
      {axes.map((axis) => {
        const attribute = attributes.find((candidate) => candidate?.key === axis.key)
        const label = localizedText(attribute?.name) || axis.key
        return (
          <SelectInput
            isClearable={false}
            key={axis.key}
            label={label}
            name={axis.key}
            onChange={(option) => {
              const selected = (option as { value?: string } | null)?.value ?? ''
              setValue({ ...current, [axis.key]: selected })
            }}
            options={[
              { label: '— انتخاب کنید —', value: '' },
              ...axis.options.map((option) => ({ label: option, value: option })),
            ]}
            path={`${valuesPath}.${axis.key}`}
            value={typeof current[axis.key] === 'string' ? (current[axis.key] as string) : ''}
          />
        )
      })}
    </div>
  )
}

export default VariationAttributesField
